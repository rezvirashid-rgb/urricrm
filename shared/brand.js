// The Urri Travels logo. It already contains the name, so the name is not written beside it.
// On a coloured background the white version is used. An uploaded logo is shown as it is, with the name.
const OWN = '/img/logo.svg';
export const isOwnLogo = src => src === OWN;
export const logoFor = (c, dark) => (isOwnLogo(c?.logo) ? { src: dark ? '/img/logo-white.svg' : OWN, named: true } : { src: c?.logo || '', named: false });
// The paper plane from the logo, for headers drawn in code.
export const PLANE = { top: 'M39.5 117.3 95.5 117.5 302 172.4 120.5 171.3Z', bottom: 'M118.5 174.4 314.5 174.8 88 284.3 33.5 284.5Z' };
