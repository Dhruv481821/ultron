import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { StatusPanel } from './status-panel.js';
import './styles.css';
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <main>
      <h1>ULTRON</h1>
      <p>Phase 1 engineering foundation</p>
      <StatusPanel />
    </main>
  </StrictMode>
);
