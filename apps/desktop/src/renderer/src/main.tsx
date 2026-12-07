import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './lib/icons';
import App from './App';
import { AppErrorBoundary } from './components/ErrorDialog';
import { I18nProvider } from './i18n';
import './styles.css';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Renderer root element #root not found.');
}

createRoot(rootEl).render(
  <StrictMode>
    <I18nProvider>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </I18nProvider>
  </StrictMode>,
);
