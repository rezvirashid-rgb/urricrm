// Starting settings for an agency, by country. Everything can be changed later in Settings.
// code, name, currency, dial code, time zone, first month of the financial year, app language
export const COUNTRIES = [
  ['BD', 'Bangladesh', 'BDT', '+880', 'Asia/Dhaka', 7], ['NP', 'Nepal', 'NPR', '+977', 'Asia/Kathmandu', 7], ['AE', 'United Arab Emirates', 'AED', '+971', 'Asia/Dubai', 1], ['AU', 'Australia', 'AUD', '+61', 'Australia/Sydney', 7],
  ['BH', 'Bahrain', 'BHD', '+973', 'Asia/Bahrain', 1], ['BT', 'Bhutan', 'BTN', '+975', 'Asia/Thimphu', 7], ['CA', 'Canada', 'CAD', '+1', 'America/Toronto', 1], ['CN', 'China', 'CNY', '+86', 'Asia/Shanghai', 1], ['EG', 'Egypt', 'EGP', '+20', 'Africa/Cairo', 7],
  ['FR', 'France', 'EUR', '+33', 'Europe/Paris', 1], ['DE', 'Germany', 'EUR', '+49', 'Europe/Berlin', 1], ['IN', 'India', 'INR', '+91', 'Asia/Kolkata', 4], ['ID', 'Indonesia', 'IDR', '+62', 'Asia/Jakarta', 1], ['IT', 'Italy', 'EUR', '+39', 'Europe/Rome', 1],
  ['JP', 'Japan', 'JPY', '+81', 'Asia/Tokyo', 4], ['KW', 'Kuwait', 'KWD', '+965', 'Asia/Kuwait', 4], ['MY', 'Malaysia', 'MYR', '+60', 'Asia/Kuala_Lumpur', 1], ['MV', 'Maldives', 'MVR', '+960', 'Indian/Maldives', 1], ['OM', 'Oman', 'OMR', '+968', 'Asia/Muscat', 1],
  ['QA', 'Qatar', 'QAR', '+974', 'Asia/Qatar', 1], ['SA', 'Saudi Arabia', 'SAR', '+966', 'Asia/Riyadh', 1], ['SG', 'Singapore', 'SGD', '+65', 'Asia/Singapore', 1], ['KR', 'South Korea', 'KRW', '+82', 'Asia/Seoul', 1], ['ES', 'Spain', 'EUR', '+34', 'Europe/Madrid', 1],
  ['LK', 'Sri Lanka', 'LKR', '+94', 'Asia/Colombo', 4], ['TH', 'Thailand', 'THB', '+66', 'Asia/Bangkok', 1], ['TR', 'Türkiye', 'TRY', '+90', 'Europe/Istanbul', 1], ['GB', 'United Kingdom', 'GBP', '+44', 'Europe/London', 4], ['US', 'United States', 'USD', '+1', 'America/New_York', 1], ['VN', 'Vietnam', 'VND', '+84', 'Asia/Ho_Chi_Minh', 1]
].map(([code, name, currency, dial, timezone, fiscal]) => ({ code, name, currency, dial, timezone, fiscal }));
export const countryOf = c => COUNTRIES.find(x => x.code === c || x.name === c);
export const PAY_MODES = { BD: ['Cash', 'Bank Transfer', 'bKash', 'Nagad', 'Rocket', 'Card', 'Cheque', 'Wallet', 'Online Link'], NP: ['Cash', 'Bank Transfer', 'eSewa', 'Khalti', 'Card', 'Cheque', 'Wallet', 'Online Link'] };
export const PAY_MODES_OTHER = ['Cash', 'Bank Transfer', 'Card', 'Cheque', 'Wallet', 'Online Link'];
export const TIMEZONES = [...new Set(COUNTRIES.map(c => c.timezone))].sort();
