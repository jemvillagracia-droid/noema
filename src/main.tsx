import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

if (navigator.storage?.persist) navigator.storage.persist().catch(() => undefined);

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Debug/test hook (used by the automated test harness).
import { db } from './db';
import { generateExam, defaultConfig } from './engine/generate';
(window as unknown as { __noema: unknown }).__noema = { db, generateExam, defaultConfig };
