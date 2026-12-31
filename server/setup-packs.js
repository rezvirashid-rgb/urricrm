// Five starting points for common kinds of agency. Each only adds words, fields, a list, messages and a workflow.
const pack = (key, name, about, parts) => ({ kind: 'urri-setup', version: 1, key, name, about, ...parts });
const field = (entity, label, type, more = {}) => ({ entity, label, type, ...more });
const msg = (name, body) => ({ name, channel: 'whatsapp', kind: 'message', language: 'en', body });
const flow = (name, tripType, title, hours = 24) => ({ name, event: 'query.created', delay_minutes: 0, conditions: [{ field: 'query.trip_type', op: 'is', value: tripType }], actions: [{ type: 'create_task', title, due_hours: hours, assign_to: 'owner' }] });

export const PACKS = [
  pack('outbound', 'Outbound holidays', 'Family, honeymoon and group trips abroad.', {
    dropdowns: { lost_reasons: ['Passport not ready', 'Flight fare went up'], themes: ['Shopping'], customer_tags: ['Frequent flyer'] },
    fields: [field('travellers', 'Passport checked', 'bool'), field('queries', 'Preferred airline', 'text')],
    lists: [{ name: 'Embassy contacts', about: 'Visa sections and submission centres', fields: [{ label: 'Country', type: 'text', required: true }, { label: 'Phone', type: 'tel' }, { label: 'Opening hours', type: 'text' }, { label: 'Notes', type: 'area' }] }],
    templates: [msg('Passport reminder', 'Hello {{first_name}}, please send us clear photos of each passport for {{trip}}. They must be valid for six months after you return.'), msg('Before you fly', 'Hello {{first_name}}, your trip {{trip}} starts on {{start_date}}. Your documents are here: {{portal_link}}')],
    workflows: [flow('Honeymoon enquiry: call today', 'Honeymoon', 'Call {{first_name}} about the honeymoon', 4)]
  }),
  pack('umrah', 'Umrah and Hajj', 'Pilgrim groups with documents, rooms and departures.', {
    dropdowns: { document_categories: ['Vaccination certificate', 'Mahram proof'], supplier_types: ['Umrah agent'], lost_reasons: ['Quota full'] },
    fields: [field('travellers', 'Mahram', 'text', { hint: 'Who travels with this pilgrim' }), field('travellers', 'Vaccination done', 'bool'), field('queries', 'Room sharing', 'select', { options: ['Two', 'Three', 'Four', 'Five or more'] })],
    lists: [{ name: 'Group leaders', about: 'Who leads each group', fields: [{ label: 'Phone', type: 'tel', required: true }, { label: 'Languages', type: 'text' }, { label: 'Trips led', type: 'number' }] }],
    templates: [msg('Umrah documents', 'Assalamu alaikum {{first_name}}. For {{trip}} we need your passport, two photos and your vaccination certificate.'), msg('Umrah briefing', 'Assalamu alaikum {{first_name}}. The briefing for {{trip}} is before {{start_date}}. We will message you the time and place.')],
    workflows: [flow('Umrah enquiry: collect documents', 'Umrah and Hajj', 'Ask {{first_name}} for passports and vaccination certificates')]
  }),
  pack('trekking', 'Trekking and adventure', 'Treks with permits, guides, porters and gear.', {
    dropdowns: { expense_categories: ['Permits', 'Porter'], themes: ['Trekking', 'Rafting'], supplier_types: ['Lodge', 'Porter service'] },
    fields: [field('travellers', 'Blood group', 'select', { options: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] }), field('travellers', 'Trekked before', 'bool'), field('queries', 'Fitness level', 'select', { options: ['Easy walks', 'Moderate', 'Strenuous'] })],
    lists: [{ name: 'Permit offices', about: 'Where each permit is issued', fields: [{ label: 'Area', type: 'text', required: true }, { label: 'Fee', type: 'money' }, { label: 'Days needed', type: 'number' }, { label: 'Notes', type: 'area' }] }],
    templates: [msg('Trek packing', 'Hello {{first_name}}, your trek {{trip}} starts on {{start_date}}. Your packing list is here: {{kit_link}}'), msg('Insurance check', 'Hello {{first_name}}, please send us your insurance that covers helicopter rescue before {{start_date}}.')],
    workflows: [flow('Adventure enquiry: check fitness', 'Adventure', 'Ask {{first_name}} about fitness and past treks')]
  }),
  pack('ticketing', 'Air ticketing', 'Fare requests, holds and ticket deadlines.', {
    dropdowns: { lost_reasons: ['Fare went up', 'Bought on the airline website'], document_categories: ['Ticket receipt'] },
    fields: [field('queries', 'Cabin', 'select', { options: ['Economy', 'Premium economy', 'Business', 'First'] }), field('queries', 'Fare held until', 'date'), field('customers', 'Frequent flyer number', 'text')],
    lists: [{ name: 'Airline contacts', fields: [{ label: 'Airline code', type: 'text' }, { label: 'Phone', type: 'tel' }, { label: 'Email', type: 'email' }, { label: 'Group desk', type: 'text' }] }],
    templates: [msg('Fare hold', 'Hello {{first_name}}, we are holding your fare. Please pay {{amount}} soon so we can issue the ticket: {{payment_link}}'), msg('Check in reminder', 'Hello {{first_name}}, online check in opens a day or two before your flight. Ask us if you need help.')],
    workflows: [{ name: 'New query: reply quickly', event: 'query.sla_missed', delay_minutes: 0, conditions: [], actions: [{ type: 'notify', who: 'manager', message: 'A fare request is waiting for a first reply' }] }]
  }),
  pack('corporate', 'Corporate and MICE', 'Company travel, meetings and events with credit terms.', {
    dropdowns: { customer_tags: ['Credit account', 'Travel desk'], task_types: ['Proposal'], expense_categories: ['Venue'] },
    fields: [field('customers', 'Purchase order needed', 'bool'), field('queries', 'Cost centre', 'text'), field('queries', 'Delegates', 'number')],
    lists: [{ name: 'Venues', about: 'Meeting places we know', fields: [{ label: 'City', type: 'text', required: true }, { label: 'Seats', type: 'number' }, { label: 'Day rate', type: 'money' }, { label: 'Notes', type: 'area' }] }],
    templates: [msg('Proposal follow up', 'Hello {{first_name}}, did the proposal {{quote_ref}} reach your team? We can adjust dates or rooms.'), msg('Delegate details', 'Hello {{first_name}}, please send the delegate list with passport names for {{trip}}.')],
    workflows: [flow('Corporate enquiry: tell the manager', 'Corporate', 'Prepare a proposal for {{name}}', 48)]
  })
];
