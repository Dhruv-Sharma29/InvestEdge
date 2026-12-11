import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/archivo'
import '@fontsource-variable/source-serif-4/opsz.css'
import App from './App.jsx'
import { applyTheme, savedTheme } from './theme.js'
import './styles.css'

applyTheme(savedTheme()) // before React renders, so views mount in the right theme
createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>)
