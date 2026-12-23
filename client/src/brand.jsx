// The company's logo and colours, used by the staff app, the sign-in page and the portals.
import { logoFor, PLANE } from '../../shared/brand.js';

export const paint = c => { for (const [k, v] of [['--side', c.accent], ['--brand', c.color], ['--hi', c.highlight]]) if (v) document.documentElement.style.setProperty(k, v); };
export function Logo({ of: c, dark = true, height }) {
  const l = logoFor(c, dark);
  return l.named ? <img className="named" src={l.src} alt={c.name} style={height ? { height } : undefined} /> : <><img src={l.src || '/icon.svg'} alt="" style={height ? { height: height * 0.6 } : undefined} />{c?.name}</>;
}
export const SignInLogo = ({ of: c }) => (c ? <div style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 17, fontWeight: 600 }}><Logo of={c} dark={false} height={78} /></div> : <div style={{ height: 78 }} />);
// Beside the sign-in form: the brand colour, the plane from the logo and its dashed trail.
export const BrandPanel = ({ text }) => <div className="pic" aria-hidden="true"><svg viewBox="0 0 700 900" preserveAspectRatio="xMidYMid slice"><path d="M-40 742C120 640 170 830 330 742S520 470 590 196" fill="none" stroke="var(--hi)" strokeWidth="3" strokeDasharray="13 12" /><g transform="translate(498 18) rotate(-38 100 100) scale(.62)"><path d={PLANE.top} fill="var(--hi)" /><path d={PLANE.bottom} fill="#fff" /></g></svg><p>{text}</p></div>;
