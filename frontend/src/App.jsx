import { MedicalRecordsProvider } from './context/MedicalRecordsContext';
import { AppRouter } from './routes/AppRouter';
import './App.css';

function App({ router }) {
  return (
    <MedicalRecordsProvider>
      <AppRouter router={router} />
    </MedicalRecordsProvider>
  );
}

export default App;
