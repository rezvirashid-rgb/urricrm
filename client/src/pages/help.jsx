import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMe, t } from '../lib.jsx';
import { Page, Card, Empty } from '../ui.jsx';

// Short how-to guides. Each one: title, the screen it is about, the permission or feature it needs, and the steps.
const GUIDES = [
  ['A new enquiry', '/queries', 'queries', ['Choose Add, or let it arrive from the website, WhatsApp or the phone.', 'Open the query to see the customer, the trip wanted and every message.', 'Move it along the stages. A follow-up date keeps it from being forgotten.']],
  ['Sell a single service', '/sale', 'bookings', ['Choose New sale and pick the customer.', 'Add each visa, ticket, hotel night or transfer. Vendor prices and your markup fill in by themselves.', 'Check the total, then save it as a booking.']],
  ['Quote and book a trip', '/quotes', 'quotes', ['Build the itinerary day by day, or start from a package.', 'Create a quotation from it and send the link to the customer.', 'When they accept, convert it to a booking.']],
  ['Take a payment', '/finance', 'finance', ['Open the booking and choose Record payment.', 'Pick how it was paid and the account it went into.', 'The receipt and what is still owed update at once.']],
  ['Get a trip ready', '/operations', 'operations', ['Operations lists what is missing for each trip: documents, vendor confirmations and vouchers.', 'Open the booking to send requests to vendors and issue vouchers.']],
  ['Vendors and their prices', '/suppliers', 'suppliers', ['Add each vendor, then what they charge and in which currency.', 'Vendors with portal access can send one price or a whole price list. Nothing is used until you approve it under Sent by vendors.']],
  ['Answer messages', '/inbox', 'messages', ['All channels come into one inbox.', 'Assign a conversation, answer it, and open a case when something needs following up.']],
  ['Help from AI', '/settings?tab=desk', 'settings', ['Write help articles under Settings, Support desk.', 'Staff can ask for a draft, a summary or a translation in a conversation. Automatic answers stay off until you turn them on.']],
  ['Bring your data across', '/settings?tab=data', 'settings', ['Upload customers, vendors, prices and open bookings from Excel or CSV.', 'Match each column to a field, then import. Rows with problems are named and skipped.', 'Set the opening balance of each cash and bank account in Finance.']],
  ['Staff and what they see', '/staff', 'staff', ['Add each person with the role that fits their work.', 'A role decides which screens open and whether costs and profit are visible.']],
  ['Keep your data safe', '/settings?tab=security', 'settings', ['A backup is made every night. Download one now and then and keep it on another device.', 'Turn on two-step sign-in for anyone who handles money.']]
];

export default function Help() {
  const me = useMe(), [q, setQ] = useState(''), words = q.trim().toLowerCase();
  const list = GUIDES.filter(([title, , mod, steps]) => me.can(mod) && (!words || `${title} ${t(title)} ${steps.join(' ')}`.toLowerCase().includes(words)));
  return <Page title="Help" sub="Short guides to the everyday tasks.">
    <input className="input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={t('Search the guides')} aria-label={t('Search the guides')} />
    {!list.length && <Empty>No guide matches.</Empty>}
    <div className="half">{list.map(([title, to, , steps]) => <Card key={title} title={title} action={<Link to={to}>{t('Open the screen')}</Link>}><ol>{steps.map(x => <li key={x}>{x}</li>)}</ol></Card>)}</div>
  </Page>;
}
