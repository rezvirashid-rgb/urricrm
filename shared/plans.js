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
  ['api', 'Lead API', 'Send leads from your own website or tools', []],
  ['custom_domain', 'Your own web address', 'Use crm.youragency.com', []],
  ['white_label', 'No product name', 'Customers see only your brand', []]
];
export const LIMITS = [['users', 'Staff logins'], ['branches', 'Branches'], ['bookings', 'Bookings a month'], ['storage_gb', 'File storage in GB']];
export const featureOf = module => FEATURES.find(f => f[3].includes(module))?.[0];
export const AGENCY_STATUS = [['trial', 'Trial'], ['active', 'Active'], ['past_due', 'Payment late'], ['read_only', 'Read only'], ['suspended', 'Suspended'], ['pending', 'Waiting for approval'], ['closed', 'Closed']];
export const TICKET_TOPICS = ['Question', 'Problem', 'Billing', 'Idea', 'Data import', 'Other'];
export const CYCLES = [['month', 'Monthly'], ['year', 'Yearly']];
