import { useState } from "react";

function MedicalRecords({ records, onAddRecord, loading }) {
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({
    title: "",
    category: "Laboratory Report",
    doctorName: "",
    hospitalName: "",
    visitDate: "",
    diagnosis: "",
  });

  function handleChange(event) {
    const { name, value } = event.target;

    setFormData((current) => ({
      ...current,
      [name]: value,
    }));
  }

  async function handleSubmit(event) {
    event.preventDefault();

    const success = await onAddRecord(formData);

    if (success) {
      setFormData({
        title: "",
        category: "Laboratory Report",
        doctorName: "",
        hospitalName: "",
        visitDate: "",
        diagnosis: "",
      });
      setShowForm(false);
    }
  }

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">MEDICAL RECORDS</p>
          <h2>Your Medical History</h2>
          <p>View and manage your submitted medical records.</p>
        </div>

        <button
          type="button"
          onClick={() => setShowForm((current) => !current)}
        >
          {showForm ? "Cancel" : "+ Add Record"}
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="record-form">
          <label>
            Record Title
            <input
              name="title"
              value={formData.title}
              onChange={handleChange}
              required
              maxLength={100}
              placeholder="Example: Blood Test"
            />
          </label>

          <label>
            Category
            <select
              name="category"
              value={formData.category}
              onChange={handleChange}
            >
              <option>Laboratory Report</option>
              <option>Prescription</option>
              <option>Radiology & Scans</option>
              <option>Consultation</option>
              <option>Vaccination</option>
              <option>Other</option>
            </select>
          </label>

          <label>
            Doctor Name
            <input
              name="doctorName"
              value={formData.doctorName}
              onChange={handleChange}
              maxLength={100}
              placeholder="Doctor's name"
            />
          </label>

          <label>
            Hospital Name
            <input
              name="hospitalName"
              value={formData.hospitalName}
              onChange={handleChange}
              maxLength={150}
              placeholder="Hospital or clinic"
            />
          </label>

          <label>
            Visit Date
            <input
              type="date"
              name="visitDate"
              value={formData.visitDate}
              onChange={handleChange}
              required
            />
          </label>

          <label>
            Diagnosis or Notes
            <textarea
              name="diagnosis"
              value={formData.diagnosis}
              onChange={handleChange}
              maxLength={2000}
              placeholder="Enter relevant details"
            />
          </label>

          <button type="submit" disabled={loading}>
            {loading ? "Saving..." : "Save Record"}
          </button>
        </form>
      )}

      <div className="records-list">
        {loading && !showForm && records.length === 0 ? (
          <p className="records-loading" aria-live="polite">
            Loading medical records...
          </p>
        ) : records.length === 0 ? (
          <p className="records-empty">No medical records have been added yet.</p>
        ) : (
          records.map((record) => (
            <article className="record-card" key={record.id}>
              <h3>{record.title}</h3>
              <p>{record.category}</p>
              <p>Doctor: {record.doctorName || "Not provided"}</p>
              <p>Hospital: {record.hospitalName || "Not provided"}</p>
              <p>Visit date: {record.visitDate}</p>
              <p>{record.diagnosis}</p>
              <span>Unverified – Patient Submitted</span>
            </article>
          ))
        )}
      </div>
    </section>
  );
}

export default MedicalRecords;
