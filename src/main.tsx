import React from 'react';
import ReactDOM from 'react-dom/client';
import { installGlobalErrorHandlers } from '@/core/diagLog';
import { App } from './App';
import './index.css';

installGlobalErrorHandlers();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
