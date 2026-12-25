import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter } from 'react-router-dom'
import './index.css'
import { AuthProvider } from './context/AuthContext.jsx'
import { appRoutes } from './routes/appRoutes.jsx'
import App from './App.jsx'

const browserRouter = createBrowserRouter(appRoutes)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthProvider>
      <App router={browserRouter} />
    </AuthProvider>
  </StrictMode>,
)
