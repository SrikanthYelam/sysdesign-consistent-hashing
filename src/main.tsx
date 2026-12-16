import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { LocalClusterEngine, type ICacheClusterEngine } from './engine';

// Composition root: swap in a remote implementation here (see README).
const engine: ICacheClusterEngine = new LocalClusterEngine();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App engine={engine} />
  </StrictMode>,
);
