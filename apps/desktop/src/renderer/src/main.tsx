import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@pos/ui/styles.css';
import './styles/app.css';
import { App } from './App';

const root = document.getElementById('root');
if (!root) throw new Error('Falta #root en index.html');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
