export const DEFAULT_SETTINGS = {
  company: {
    name: 'Urri Travels', legal_name: 'Urri Travels', tagline: 'Journeys, looked after end to end', address: '', phone: '', whatsapp: '', email: '', website: 'https://urritravels.com', tax_no: '',
    base_currency: 'BDT', dial_code: '+880', timezone: '', fiscal_month: 7, color: '#4902bc', accent: '#4902bc', highlight: '#f97171', logo: '/img/logo.svg', google_review_url: '', social_review_url: '', emergency_phone: '', home_country: 'Bangladesh', bank_details: '', mobile_wallets: ''
  },
  numbering: {
    query: 'UTQ-{YY}{MM}-{SEQ:4}', customer: 'UTC-{SEQ:5}', itinerary: 'UTI-{YY}{MM}-{SEQ:4}', quote: 'UTQT-{YY}{MM}-{SEQ:4}', booking: 'UTB-{YY}{MM}-{SEQ:4}',
    proforma: 'PI/{FY}/{SEQ:4}', invoice: 'INV/{FY}/{SEQ:4}', credit_note: 'CN/{FY}/{SEQ:4}', receipt: 'RCT/{FY}/{SEQ:4}', refund: 'RFD/{FY}/{SEQ:4}', voucher: 'V-{YY}{MM}-{SEQ:4}', complaint: 'TKT-{SEQ:5}', agent: 'AG-{SEQ:4}', package: 'PKG-{SEQ:4}', sale: 'UTS-{YY}{MM}-{SEQ:4}', pay_run: 'PAY-{YY}{MM}-{SEQ:4}', vendor_credit: 'VC-{SEQ:5}', rfq: 'ASK-{YY}{MM}-{SEQ:4}', payment_proof: 'SLIP-{SEQ:5}', change: 'CHG-{SEQ:5}', claim: 'CLM-{SEQ:5}'
  },
  leads: { sla_minutes: 15, auto_reassign: true, max_reassign: 3, duplicate_days: 90, spam_words: ['viagra', 'casino', 'crypto investment', 'seo services', 'backlinks', 'loan offer'], default_team_id: null, api_key: '',
    source_scores: { Referral: 20, 'Repeat Customer': 20, 'Walk-in': 18, Phone: 16, Website: 14, WhatsApp: 14, 'Google Ads': 12, 'Facebook Ads': 9, 'Instagram Ads': 9, Email: 11, 'B2B Agent': 15, Marketplace: 7, 'Landing Page': 12, 'Bulk Upload': 5 } },
  sales: { min_margin_pct: 10, max_discount_pct: 5, quote_validity_days: 7, default_markup_type: 'percent', default_markup_value: 15, agent_markup_value: 10, low_margin_approval: true, rate_margin_pct: 0, rate_alert_pct: 2, weekend_nights: [4, 5] },
  packs: {
    pilgrim_checks: [{ name: 'Passport handed in', who: 'all' }, { name: 'Vaccine certificate', who: 'all' }, { name: 'Passport photos', who: 'all' }, { name: 'Briefing attended', who: 'all' }], guardian_women_under: 0,
    sleep_gain: 500, from_altitude: 3000, rest_after: 1000, crew_load: 30, health_delete_days: 90,
    health_questions: ['Do you have a heart problem or high blood pressure?', 'Do you have asthma or another lung problem?', 'Have you ever been ill from altitude?', 'Do you have diabetes or epilepsy?', 'Did you have an operation or a hospital stay in the last 12 months?', 'Are you pregnant?', 'Do you have an allergy to medicine, food or insects?'],
    permits: [{ region: 'Everest Region', name: 'Sagarmatha National Park permit' }, { region: 'Everest Region', name: 'Local municipality permit' }, { region: 'Annapurna', name: 'Annapurna Conservation Area permit' }, { region: 'Langtang', name: 'Langtang National Park permit' }, { region: 'Manaslu', name: 'Manaslu restricted area permit' }, { region: 'Manaslu', name: 'Manaslu Conservation Area permit' }, { region: '', name: 'Trekker registration card, where the area asks for it' }],
    prepare: ['Learn the steps of Umrah with the guide book from our office', 'Pack two sets of ihram or modest clothes, and unscented soap', 'Keep your ID card on you at all times', 'Walk every day in the weeks before you leave', 'Bring your medicine with the prescription']
  },
  claims: { close_after_days: 7, remind_days: 7, claim_days: { insurance: 30, airline: 30, baggage: 7, visa: 30 }, claim_papers: {}, low_score: 2, offer_limit: 5000, offer_days: 30, album_days: 60, again_months: 11, passport_months: 8 },
  growth: { cart_minutes: 60, sequence_id: null, gift_on: true, gift_min: 1000, gift_max: 200000, gift_months: 12, credit_months: 12 },
  livetrip: { recheck_on: true, recheck_days: 3, sos_repeat: 3, sos_mobiles: [], packing: ['Passport and copies', 'Tickets and vouchers', 'Phone charger and plug adapter', 'Medicines and prescriptions', 'Some cash in the local currency', 'Comfortable shoes', 'Light jacket', 'Sun cream and hat'] },
  privacy: { passport_keep_months: 24 },
  selfservice: { change_fee_pct: 5, min_days: 7, sign_terms: false, passport_months: 6 },
  payment: { plans: [{ name: 'Three parts', steps: [{ label: 'Deposit', pct: 30, when: 'after', days: 0 }, { label: 'Second part', pct: 40, when: 'before', days: 45 }, { label: 'Balance', pct: 30, when: 'before', days: 21 }] }, { name: 'Monthly, four parts', steps: [{ label: 'Part 1', pct: 25, when: 'after', days: 0 }, { label: 'Part 2', pct: 25, when: 'after', days: 30 }, { label: 'Part 3', pct: 25, when: 'after', days: 60 }, { label: 'Part 4', pct: 25, when: 'after', days: 90 }] }], late_fee: { on: false, pct: 2, after_days: 7 }, advance_pct: 30, balance_days_before: 21, reminder_days: [7, 3, 1], supplier_request_on: 'first_payment', supplier_reminder_hours: 24, modes: ['Cash', 'Bank Transfer', 'bKash', 'Nagad', 'Rocket', 'eSewa', 'Khalti', 'Card', 'Cheque', 'Wallet', 'Online Link'] },
  cancellation_policy: [{ days: 30, pct: 10 }, { days: 15, pct: 25 }, { days: 7, pct: 50 }, { days: 0, pct: 100 }],
  terms: {
    booking: 'Prices are subject to availability at the time of confirmation.\nRooms and services are held only after the advance payment is received.\nCheck-in and check-out times follow the hotel policy.',
    payment: '30% advance to confirm. Balance 21 days before departure.',
    cancellation: '30+ days before travel: 10% of the trip cost.\n15-29 days: 25%.\n7-14 days: 50%.\nLess than 7 days: 100%.',
    privacy: 'We use your details only to plan and operate your trip. You can ask for a copy or removal at any time.'
  },
  approvals: {
    discount: [{ role: 'Sales Manager' }, { role: 'Branch Manager', above: 10 }],
    low_margin: [{ role: 'Sales Manager' }, { role: 'Branch Manager', below: 5 }],
    refund: [{ role: 'Finance' }, { role: 'Branch Manager', above_amount: 60000 }],
    cancellation: [{ role: 'Branch Manager' }],
    leave: [{ role: 'manager' }],
    vendor_payment: [{ role: 'Branch Manager' }],
    offer: [{ role: 'Branch Manager' }],
    bank_change: [{ role: 'Finance' }],
    export: [{ role: 'Super Admin' }],
    bank_change: [{ role: 'Finance' }],
    export: [{ role: 'Super Admin' }],
    escalate_after_hours: 24
  },
  dropdowns: {
    countries: ['Bangladesh', 'Nepal', 'India', 'Thailand', 'Malaysia', 'Singapore', 'United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Indonesia', 'Maldives', 'Sri Lanka', 'Bhutan', 'Vietnam', 'China', 'Türkiye', 'Egypt', 'Japan', 'South Korea', 'United Kingdom', 'Australia', 'United States'],
    sources: ['Website', 'WhatsApp', 'Facebook Ads', 'Instagram Ads', 'Google Ads', 'Email', 'Phone', 'Landing Page', 'B2B Agent', 'Marketplace', 'Walk-in', 'Referral', 'Repeat Customer', 'Bulk Upload'],
    trip_types: ['Honeymoon', 'Family', 'Group', 'Corporate', 'MICE', 'Umrah and Hajj', 'Pilgrimage', 'Adventure', 'Leisure', 'Medical', 'Cruise', 'Solo'],
    lost_reasons: ['Price too high', 'Chose a competitor', 'Plan dropped', 'No response', 'Dates not available', 'Visa issue', 'Booked directly', 'Other'],
    hotel_categories: ['Budget', '3 Star', '4 Star', '5 Star', 'Villa / Boutique'],
    task_types: ['Call', 'WhatsApp', 'Email', 'Meeting', 'Document collection', 'Payment follow-up', 'Operations', 'Other'],
    call_outcomes: ['Interested', 'Call back later', 'Not reachable', 'Not interested', 'Wrong number', 'Booked', 'Voicemail'],
    expense_categories: ['Marketing', 'Travel', 'Courier', 'Bank charges', 'Guide', 'Office', 'Other'],
    customer_tags: ['VIP', 'Repeat', 'Corporate', 'Honeymooner', 'Senior', 'Family'],
    departments: ['Sales', 'Operations', 'Reservations', 'Finance', 'Marketing', 'Support', 'Management'],
    document_categories: ['Passport', 'Visa', 'ID', 'Ticket', 'Voucher', 'Contract', 'Invoice', 'Rate sheet', 'Insurance', 'Photo', 'KYC', 'NID', 'Attachment', 'Voice note', 'Other'],
    supplier_types: ['Hotel', 'DMC', 'Travel agency', 'Transporter', 'Activity provider', 'Guide', 'Airline', 'Visa agent', 'Insurer', 'Other'],
    themes: ['Beach', 'Mountains', 'Culture', 'Wildlife', 'City', 'Wellness', 'Food', 'Snow', 'Islands', 'Desert'],
    leave_types: ['Casual', 'Sick', 'Earned', 'Unpaid', 'Comp-off']
  },
  loyalty: { enabled: true, points_per_1000: 10, point_value: 1, referral_points: 500 },
  security: { session_timeout_minutes: 60, ip_allowlist: [], require_2fa: false, require_2fa_sensitive: true, export_limit: 5000, export_alert: 1000, export_limit: 5000, export_alert: 1000, max_failed_logins: 5, lockout_minutes: 15, backup_hour: 2, backup_keep: 14 },
  chatbot: { enabled: true, greeting: 'Hi! Welcome to {{company}}. I can note a few details so a travel expert can help you faster.', questions: [
    { key: 'destination', text: 'Which destination are you planning to visit?' },
    { key: 'travel_month', text: 'When would you like to travel? (month or date)' },
    { key: 'pax', text: 'How many adults and children are travelling? (e.g. 2 adults 1 child)' },
    { key: 'budget', text: 'What is your approximate total budget?' }
  ], done: 'Thank you! Your travel expert will message you here shortly.' },
  ivr: { enabled: true, greeting: 'Welcome to {{company}}.', options: [{ digit: '1', label: 'New holiday enquiry', department: 'Sales' }, { digit: '2', label: 'An existing booking', department: 'Operations' }, { digit: '3', label: 'Payments', department: 'Finance' }] },
  features_off: [],
  website: { currencies: ['BDT', 'NPR', 'USD'] },
  automation: { drip_enabled: true, digest_hour: 9, digest_enabled: true, performance_report: 'weekly' },
  exports: { audit: true },
  // Automatic answers stay off until a Super Admin turns them on.
  ai: { auto: false, channels: ['web'], per_chat: 5, voice: 'off' },
  // Support desk. Opening days count from Sunday = 0; Friday is closed in Bangladesh.
  support: {
    hours: { from: '09:30', to: '18:30', closed_days: [5] },
    away: { enabled: false, text: 'Thank you for writing to {{company}}. Our office is closed now and we will answer when we open. If you are travelling and need help urgently, please call us.' },
    reply_minutes: { urgent: 15, high: 60, normal: 240, low: 1440 }, rating: true
  },
  // Values set here from the UI. Secrets are stored encrypted (see integrations.js).
  integrations: {},
  vapid: null
};
