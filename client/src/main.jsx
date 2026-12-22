import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import './styles.css';
import { Loading, Toasts, DialogHost } from './ui.jsx';
import App from './app.jsx';
const Portal = lazy(() => import('./pages/portals.jsx'));
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => {});
createRoot(document.getElementById('root')).render(<BrowserRouter><Suspense fallback={<Loading />}><Routes><Route path="/portal/*" element={<Portal kind="customer" />} /><Route path="/agent/*" element={<Portal kind="agent" />} /><Route path="/supplier/*" element={<Portal kind="supplier" />} /><Route path="*" element={<App />} /></Routes></Suspense><DialogHost /><Toasts /></BrowserRouter>);
