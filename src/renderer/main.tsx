import React from 'react';
import ReactDOM from 'react-dom/client';
import { initRuntimeBridge } from './bridge';
import { App } from './App';
import './index.css';

initRuntimeBridge();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
