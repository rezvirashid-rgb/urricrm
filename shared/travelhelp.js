// Public emergency numbers and a few phrases by country. Shown on the trip page as a help, never in place of asking locally.
// name: [police, ambulance, tourist police]. Agencies add their own contacts under Operations > Emergency contacts.
export const EMERGENCY = {
  Bangladesh: ['999', '999'], Nepal: ['100', '102', '1144'], India: ['112', '112'], Bhutan: ['113', '112'], 'Sri Lanka': ['119', '1990'], Maldives: ['119', '102'], Thailand: ['191', '1669', '1155'], Malaysia: ['999', '999'], Singapore: ['999', '995'], Indonesia: ['110', '118'], Vietnam: ['113', '115'],
  'United Arab Emirates': ['999', '998'], 'Saudi Arabia': ['999', '997'], Qatar: ['999', '999'], Oman: ['9999', '9999'], Kuwait: ['112', '112'], Bahrain: ['999', '999'], Turkey: ['112', '112'], Egypt: ['122', '123', '126'], China: ['110', '120'], Japan: ['110', '119'], 'South Korea': ['112', '119'], 'United Kingdom': ['999', '999'], France: ['112', '112'], Italy: ['112', '112'], Germany: ['112', '112'], Spain: ['112', '112'], Switzerland: ['112', '112'], Netherlands: ['112', '112'], 'United States': ['911', '911'], Canada: ['911', '911'], Australia: ['000', '000']
};
const SPEAK = { Thailand: 'th', 'United Arab Emirates': 'ar', 'Saudi Arabia': 'ar', Qatar: 'ar', Oman: 'ar', Kuwait: 'ar', Bahrain: 'ar', Egypt: 'ar', Malaysia: 'ms', Indonesia: 'id', India: 'hi', Nepal: 'ne', Turkey: 'tr', Vietnam: 'vi', Bangladesh: 'bn' };
const NAMES = { th: 'Thai', ar: 'Arabic', ms: 'Malay', id: 'Indonesian', hi: 'Hindi', ne: 'Nepali', tr: 'Turkish', vi: 'Vietnamese', bn: 'Bangla' };
const ASK = ['Hello', 'Thank you', 'How much is it?', 'Where is the toilet?', 'Help!', 'I need a doctor'];
const SAY = {
  th: ['สวัสดี (sawatdee)', 'ขอบคุณ (khop khun)', 'เท่าไหร่ (thao rai)', 'ห้องน้ำอยู่ที่ไหน (hong nam yu thi nai)', 'ช่วยด้วย (chuay duay)', 'ฉันต้องการหมอ (chan tongkan mo)'],
  ar: ['مرحبا (marhaba)', 'شكرا (shukran)', 'بكم هذا؟ (bikam hadha)', 'أين الحمام؟ (ayn al-hammam)', 'النجدة (an-najda)', 'أحتاج طبيبا (ahtaj tabiban)'],
  ms: ['Helo', 'Terima kasih', 'Berapa harganya?', 'Di mana tandas?', 'Tolong!', 'Saya perlu doktor'],
  id: ['Halo', 'Terima kasih', 'Berapa harganya?', 'Di mana toilet?', 'Tolong!', 'Saya butuh dokter'],
  hi: ['नमस्ते (namaste)', 'धन्यवाद (dhanyavaad)', 'कितने का है? (kitne ka hai)', 'शौचालय कहाँ है? (shauchalay kahan hai)', 'मदद! (madad)', 'मुझे डॉक्टर चाहिए (mujhe doctor chahiye)'],
  ne: ['नमस्ते (namaste)', 'धन्यवाद (dhanyabad)', 'कति हो? (kati ho)', 'शौचालय कहाँ छ? (shauchalaya kaha chha)', 'गुहार! (guhaar)', 'मलाई डाक्टर चाहियो (malai daktar chahiyo)'],
  tr: ['Merhaba', 'Teşekkür ederim', 'Ne kadar?', 'Tuvalet nerede?', 'İmdat!', 'Bir doktora ihtiyacım var'],
  vi: ['Xin chào', 'Cảm ơn', 'Bao nhiêu tiền?', 'Nhà vệ sinh ở đâu?', 'Cứu tôi với!', 'Tôi cần bác sĩ'],
  bn: ['হ্যালো (hello)', 'ধন্যবাদ (dhonnobad)', 'দাম কত? (dam koto)', 'টয়লেট কোথায়? (toilet kothay)', 'বাঁচান! (bachan)', 'আমার ডাক্তার দরকার (amar daktar dorkar)']
};
export const phrasesFor = country => { const k = SPEAK[country]; return k ? { language: NAMES[k], list: ASK.map((a, i) => [a, SAY[k][i]]) } : null; };
