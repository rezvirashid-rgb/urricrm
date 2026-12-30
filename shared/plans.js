// What a subscription plan can switch on or limit. Used by the server, the agency's screens and the owner's console.
// key, name, what it gives, staff-app areas it opens
export const FEATURES = [
  ['website', 'Public website', 'Trip pages, enquiry forms and online booking', []],
  ['supplier_portal', 'Supplier portal', 'Suppliers confirm requests and send bills themselves', []],
  ['agents', 'B2B agents', 'Sub-agents with their own prices, wallet and portal', ['agents']],
  ['departures', 'Group departures', 'Fixed-date tours with seats, rooming and waiting lists', ['departures']],
  ['marketing', 'Marketing', 'Campaigns, customer groups and follow-up sequences', ['marketing']],
  ['automation', 'Automation', 'Your own if-this-then-that rules', ['workflows']],
  ['tracking', 'Staff tracking', 'Attendance, leave and field check-ins', ['tracking']],
  ['vendor_finance', 'Vendor accounts', 'What you owe by currency, payment runs, vendor credits and statement checks', []],
  ['rfq', 'Vendor price requests', 'Ask several vendors for a price and compare the answers', []],
  ['traveller_app', 'Traveller self-service', 'Split payments, payment slips, change requests, signed terms and the live trip page', []],
  ['trip_desk', 'Live trip desk', 'Red, amber and green for each trip, flight changes, vendor re-checks and quick vendor replacement', []],
  ['group_tools', 'Group leader page', 'Roll call, rooms, notices, expenses and incidents from the leader’s phone', []],
  ['pilgrim', 'Umrah and Hajj', 'Pilgrim checklist, visa batches, hotel stays, bus seats and ID cards for groups', []],
  ['trekking', 'Trekking', 'Routes with heights, permits, health forms, crew wages and gear for hire', []],
  ['corporate', 'Company travel and events', 'Travel policy, cost centres, trip approval, spending, event sign-up and door check-in', []],
  ['growth', 'Winning customers', 'Unfinished bookings, price alerts, group sign-up pages, gift vouchers, travel credit, reviews and agent pages', []],
  ['claims', 'After the trip', 'Trip account closing, insurance and airline claims, offers to unhappy guests, photo albums and yearly reminders', []],
  ['support', 'Support desk', 'One timeline per person, cases, queues, opening hours and reply deadlines', []],
  ['api', 'Partner API', 'Send leads in, read bookings and trips, and be told what happens, from your own website or tools', []],
  ['custom_domain', 'Your own web address', 'Use crm.youragency.com', []],
  ['white_label', 'No product name', 'Customers see only your brand', []]
];
export const LIMITS = [['users', 'Staff logins'], ['branches', 'Branches'], ['bookings', 'Bookings a month'], ['storage_gb', 'File storage in GB']];
export const featureOf = module => FEATURES.find(f => f[3].includes(module))?.[0];
export const AGENCY_STATUS = [['trial', 'Trial'], ['active', 'Active'], ['past_due', 'Payment late'], ['read_only', 'Read only'], ['suspended', 'Suspended'], ['pending', 'Waiting for approval'], ['closed', 'Closed']];
export const TICKET_TOPICS = ['Question', 'Problem', 'Billing', 'Idea', 'Data import', 'Other'];
export const CYCLES = [['month', 'Monthly'], ['year', 'Yearly']];
// "3 staff logins", "1 branch", "No limit on bookings a month"
const UNIT = { users: ['staff login', 'staff logins'], branches: ['branch', 'branches'], bookings: ['booking a month', 'bookings a month'], storage_gb: ['GB of files', 'GB of files'] };
export const limitTexts = (l = {}) => LIMITS.map(([k]) => { const n = Number(l?.[k]) || 0; return n ? `${n} ${UNIT[k][n === 1 ? 0 : 1]}` : `Unlimited ${UNIT[k][1]}`; });
