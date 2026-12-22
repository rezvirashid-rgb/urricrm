import { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { get, post, run, t } from '../lib.jsx';
import { Btn, Form, Loading, f } from '../ui.jsx';

const Frame = ({ children }) => <div className="auth"><div><div className="inner">{children}</div></div><div className="pic" style={{ backgroundImage: 'url(/img/kashmir.jpg)' }} /></div>;
const useTry = () => { const [busy, setB] = useState(false), [err, setE] = useState(''); return { busy, err, go: async fn => { setB(true); setE(''); try { return await fn(); } catch (e) { setE(e.message); } finally { setB(false); } } }; };
const Err = ({ x }) => (x ? <p className="err full" role="alert">{x}</p> : null);

export function Login({ done }) {
  const [mode, setMode] = useState('in'), [code, setCode] = useState(false), [msg, setMsg] = useState(''), [brand, setBrand] = useState(null), T = useTry();
  useEffect(() => { fetch('/api/portal/brand').then(r => r.json()).then(setBrand).catch(() => {}); }, []);
  if (mode === 'forgot') return <Frame><h1>{t('Reset your password')}</h1>{msg ? <p>{t(msg)}</p> : <Form fields={[f('email', 'Work email', 'email', { req: 1, full: true, auto: 'username' })]} onSubmit={v => T.go(async () => setMsg((await post('/auth/forgot', v)).message))}><Err x={T.err} /><Btn kind="primary" type="submit" busy={T.busy} className="btn primary full">Send reset link</Btn></Form>}<button type="button" className="aslink" onClick={() => { setMode('in'); setMsg(''); }}>{t('Back to sign in')}</button></Frame>;
  return <Frame><div style={{ display: 'flex', gap: 12, alignItems: 'center' }}><img src={brand?.logo || '/icon.svg'} alt="" height="38" /><b style={{ fontSize: 17 }}>{brand?.name || 'Urri Travels'}</b></div><h1>{t('Sign in')}</h1>
    <Form fields={[f('email', 'Work email', 'email', { req: 1, full: true, auto: 'username' }), f('password', 'Password', 'password', { req: 1, full: true, auto: 'current-password' }), code && f('code', 'Code from your authenticator app', 'text', { req: 1, full: true, auto: 'one-time-code' })]} onSubmit={v => T.go(async () => { const r = await post('/auth/login', v); if (r.need_2fa) return setCode(true); await done(); })}><Err x={T.err} /><Btn type="submit" busy={T.busy} className="btn primary full">Sign in</Btn></Form>
    <button type="button" className="aslink" onClick={() => setMode('forgot')}>{t('Forgot your password?')}</button>
    <p className="mute">{t('Customer, agent or supplier?')} <Link to="/portal">{t('Customer portal')}</Link> · <Link to="/agent">{t('Agent portal')}</Link> · <Link to="/supplier">{t('Supplier portal')}</Link></p></Frame>;
}
const NEW = [f('password', 'New password', 'password', { req: 1, full: true, hint: 'At least 10 characters, with letters and a number' }), f('again', 'New password again', 'password', { req: 1, full: true })];
const same = v => { if (v.password !== v.again) throw new Error(t('The two passwords do not match')); };
export function ChangePassword({ done }) {
  const T = useTry();
  return <Frame><h1>{t('Choose your own password')}</h1><p className="mute">{t('You signed in with a temporary password.')}</p><Form fields={[f('current', 'Temporary password', 'password', { req: 1, full: true, auto: 'current-password' }), ...NEW]} onSubmit={v => T.go(async () => { same(v); await post('/auth/password', v); await done(); })}><Err x={T.err} /><Btn type="submit" busy={T.busy} className="btn primary full">Save password</Btn></Form></Frame>;
}
export function ResetPage() {
  const [sp] = useSearchParams(), [ok, setOk] = useState(false), T = useTry();
  return <Frame><h1>{t('Set a new password')}</h1>{ok ? <><p>{t('Your password is changed.')}</p><Btn kind="primary" href="/">Sign in</Btn></> : <Form fields={NEW} onSubmit={v => T.go(async () => { same(v); await post('/auth/reset', { token: sp.get('token'), password: v.password }); setOk(true); })}><Err x={T.err} /><Btn type="submit" busy={T.busy} className="btn primary full">Save password</Btn></Form>}</Frame>;
}
export function TwoFactor({ done }) {
  const [s, set] = useState(null), T = useTry();
  useEffect(() => { run(() => post('/auth/2fa/setup').then(set)); }, []);
  if (!s) return <Loading />;
  return <><p>{t('Scan this code with an authenticator app, then enter the six digits it shows.')}</p><img src={s.qr} alt={t('Code to scan')} width="200" /><small>{t('Or type this key')}: <code>{s.secret}</code></small><Form fields={[f('code', 'Six-digit code', 'text', { req: 1, full: true, auto: 'one-time-code' })]} onSubmit={v => T.go(async () => { await post('/auth/2fa/enable', v); await done(); })}><Err x={T.err} /><Btn type="submit" busy={T.busy} className="btn primary full">Turn on</Btn></Form></>;
}
export const Setup2fa = ({ done }) => <Frame><h1>{t('Set up two-factor login')}</h1><p className="mute">{t('Your company requires it.')}</p><TwoFactor done={done} /></Frame>;
export { get };
