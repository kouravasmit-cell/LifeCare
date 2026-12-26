import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../firebase/firebase', () => ({
  db: {},
}));

import MedicalRecords from './MedicalRecords';
import { SAVE_RECORD_STATUS } from '../hooks/useMedicalRecords';

const sampleRecord = {
  id: 'rec-1',
  patientUid: 'uid-a',
  title: 'Annual Checkup',
  category: 'Legacy Custom Category',
  doctorName: '',
  hospitalName: '',
  visitDate: '',
  diagnosis: '',
  verificationStatus: 'unverified',
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function openAndFillForm(overrides = {}) {
  fireEvent.click(screen.getByRole('button', { name: '+ Add Record' }));
  fireEvent.change(screen.getByLabelText('Record Title'), {
    target: { value: overrides.title ?? 'Blood Panel' },
  });
  fireEvent.change(screen.getByLabelText('Visit Date'), {
    target: { value: overrides.visitDate ?? '2026-12-01' },
  });
  if (overrides.doctorName !== undefined) {
    fireEvent.change(screen.getByLabelText('Doctor Name'), {
      target: { value: overrides.doctorName },
    });
  }
}

describe('MedicalRecords component', () => {
  it('separates recordsLoading from recordSaving states', () => {
    const { rerender } = render(
      <MedicalRecords
        records={[]}
        recordsLoading
        recordSaving={false}
        onAddRecord={vi.fn()}
      />,
    );

    expect(screen.getByText('Loading medical records...')).toBeInTheDocument();

    // Opening the form during initial list loading must not show "Saving...".
    fireEvent.click(screen.getByRole('button', { name: '+ Add Record' }));
    expect(screen.getByRole('button', { name: 'Save Record' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Saving...' })).not.toBeInTheDocument();

    rerender(
      <MedicalRecords
        records={[sampleRecord]}
        recordsLoading
        recordSaving={false}
        onAddRecord={vi.fn()}
      />,
    );
    expect(screen.getByText('Refreshing medical records...')).toBeInTheDocument();
    expect(screen.getByText('Annual Checkup')).toBeInTheDocument();
  });

  it('shows empty state and safe fallbacks including historical categories and verification status', () => {
    const { rerender } = render(
      <MedicalRecords
        records={[]}
        recordsLoading={false}
        recordSaving={false}
        onAddRecord={vi.fn()}
      />,
    );
    expect(
      screen.getByText('No medical records have been added yet.'),
    ).toBeInTheDocument();

    rerender(
      <MedicalRecords
        records={[
          sampleRecord,
          {
            ...sampleRecord,
            id: 'rec-2',
            title: 'Verified Record',
            verificationStatus: 'verified',
          },
        ]}
        recordsLoading={false}
        recordSaving={false}
        onAddRecord={vi.fn()}
      />,
    );

    expect(screen.getAllByText('Legacy Custom Category').length).toBe(2);
    expect(screen.getAllByText('Doctor: Not provided').length).toBe(2);
    expect(screen.getAllByText('Hospital: Not provided').length).toBe(2);
    expect(screen.getAllByText('Visit date: Not provided').length).toBe(2);
    expect(screen.getByText('Unverified – Patient Submitted')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
  });

  it('shows load error and calls refresh-only Retry without submitting a record', () => {
    const onRefresh = vi.fn();
    const onAddRecord = vi.fn();

    render(
      <MedicalRecords
        records={[]}
        recordsError="Unable to load medical records. Please try again."
        onRefresh={onRefresh}
        onAddRecord={onAddRecord}
      />,
    );

    expect(
      screen.getByText('Unable to load medical records. Please try again.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onAddRecord).not.toHaveBeenCalled();
  });

  it('rejects whitespace-only titles and invalid dates inline without calling onAddRecord', async () => {
    const onAddRecord = vi.fn();

    render(<MedicalRecords records={[]} onAddRecord={onAddRecord} />);
    openAndFillForm({ title: '   ', visitDate: '2025-02-29' });
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));

    expect(
      await screen.findByText('Please enter a record title.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Please select a visit date.'),
    ).toBeInTheDocument();
    expect(onAddRecord).not.toHaveBeenCalled();
  });

  it('resets and closes the form on SAVED and SAVED_REFRESH_FAILED statuses', async () => {
    const onAddRecord = vi.fn().mockResolvedValueOnce({
      status: SAVE_RECORD_STATUS.SAVED,
    });

    const { rerender } = render(
      <MedicalRecords records={[]} onAddRecord={onAddRecord} />,
    );
    openAndFillForm({ title: 'Checkup 1' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    });
    expect(screen.queryByLabelText('Record Title')).not.toBeInTheDocument();

    onAddRecord.mockResolvedValueOnce({
      status: SAVE_RECORD_STATUS.SAVED_REFRESH_FAILED,
    });
    openAndFillForm({ title: 'Checkup 2' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    });
    expect(screen.queryByLabelText('Record Title')).not.toBeInTheDocument();

    const onRefresh = vi.fn();
    rerender(
      <MedicalRecords
        records={[]}
        refreshNotice="Your record was saved, but we could not refresh the list right now. Click Retry to reload your records without submitting it again."
        onRefresh={onRefresh}
        onAddRecord={onAddRecord}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Your record was saved',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onAddRecord).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText('Record Title')).not.toBeInTheDocument();
  });

  it('keeps the form open and preserves draft on SAVE_FAILED', async () => {
    const onAddRecord = vi.fn().mockResolvedValueOnce({
      status: SAVE_RECORD_STATUS.SAVE_FAILED,
      error: 'Unable to save medical record. Please try again.',
    });

    render(
      <MedicalRecords
        records={[]}
        saveError="Unable to save medical record. Please try again."
        onAddRecord={onAddRecord}
      />,
    );
    openAndFillForm({ title: 'Preserved Title', doctorName: 'Dr. Keep' });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    });

    expect(screen.getByLabelText('Record Title')).toHaveValue('Preserved Title');
    expect(screen.getByLabelText('Doctor Name')).toHaveValue('Dr. Keep');
    expect(
      screen.getByText('Unable to save medical record. Please try again.'),
    ).toBeInTheDocument();
  });

  it('prevents duplicate submissions and disables unsafe interactions while saving', async () => {
    const deferredSave = createDeferred();
    const onAddRecord = vi.fn(() => deferredSave.promise);

    const { rerender } = render(
      <MedicalRecords records={[]} onAddRecord={onAddRecord} />,
    );
    openAndFillForm({ title: 'Single Submit Test' });

    const form = screen.getByLabelText('Record Title').closest('form');
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onAddRecord).toHaveBeenCalledTimes(1);

    rerender(
      <MedicalRecords records={[]} recordSaving onAddRecord={onAddRecord} />,
    );
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByLabelText('Record Title')).toBeDisabled();

    await act(async () => {
      deferredSave.resolve({ status: SAVE_RECORD_STATUS.SAVED });
    });
    expect(onAddRecord).toHaveBeenCalledTimes(1);
  });

  it('disables Retry buttons while a record save is active', () => {
    const onRefresh = vi.fn();

    render(
      <MedicalRecords
        records={[]}
        recordSaving
        recordsLoading={false}
        recordsError="Unable to load medical records. Please try again."
        refreshNotice="Your record was saved, but we could not refresh the list right now."
        onRefresh={onRefresh}
        onAddRecord={vi.fn()}
      />,
    );

    const retryButtons = screen.getAllByRole('button', { name: 'Retry' });
    expect(retryButtons).toHaveLength(2);
    for (const button of retryButtons) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
