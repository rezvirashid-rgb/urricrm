import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Outlet, RouterProvider } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import './styles.css';
import { Loading, Toasts, DialogHost } from './ui.jsx';
import App from './app.jsx';
import { apply } from './theme.js';
import { watchTables } from './tables.js';
import './drag.js';
import { NetBar } from './netbar.jsx';
apply(); watchTables();
const Portal = lazy(() => import('./pages/portals.jsx')), Console = lazy(() => import('./platform.jsx'));
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => {});
// Dialogs need the signed-in person, so the staff app mounts its own host inside its provider.
const P = ({ kind }) => <><Portal kind={kind} /><DialogHost /></>;
const Root = () => <><Suspense fallback={<Loading />}><Outlet /></Suspense><NetBar /><Toasts /></>;
const router = createBrowserRouter([{ element: <Root />, children: [{ path: '/portal/*', element: <P kind="customer" /> }, { path: '/agent/*', element: <P kind="agent" /> }, { path: '/supplier/*', element: <P kind="supplier" /> }, { path: '/console/*', element: <Console /> }, { path: '*', element: <App /> }] }]);
createRoot(document.getElementById('root')).render(<RouterProvider router={router} />);
