import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router-dom';
import './index.css';
import { ConfigErrorScreen } from './components/auth/ConfigErrorScreen.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { firebaseConfigError } from './firebase/firebase.js';
import { appRoutes } from './routes/appRoutes.jsx';
import App from './App.jsx';

const root = createRoot(document.getElementById('root'));

if (firebaseConfigError) {
  root.render(
    <StrictMode>
      <ConfigErrorScreen error={firebaseConfigError} />
    </StrictMode>,
  );
} else {
  const browserRouter = createBrowserRouter(appRoutes);
  root.render(
    <StrictMode>
      <AuthProvider>
        <App router={browserRouter} />
      </AuthProvider>
    </StrictMode>,
  );
}
