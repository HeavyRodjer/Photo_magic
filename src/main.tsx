import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initPwa } from './components/PwaPrompt';
import './index.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Service worker (precaches the whole app + fonts: 100% offline after the first visit) + install prompt.
initPwa();
