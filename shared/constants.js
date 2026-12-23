export const MODULES = [
  ['queries', 'Queries & pipeline'], ['tasks', 'Tasks & follow-ups'], ['customers', 'Customers & travellers'], ['packages', 'Packages'], ['itineraries', 'Itineraries'], ['quotes', 'Quotations'], ['bookings', 'Bookings'],
  ['hotels', 'Hotel inventory'], ['transport', 'Transport & fleet'], ['activities', 'Sightseeing & activities'], ['departures', 'Group departures'], ['flights', 'Flights & tickets'], ['visa', 'Visa & insurance'], ['suppliers', 'Suppliers'],
  ['finance', 'Finance'], ['communication', 'Communication'], ['marketing', 'Marketing'], ['staff', 'Staff'], ['tracking', 'Staff tracking'], ['roles', 'Roles & permissions'], ['workflows', 'Automation'], ['approvals', 'Approvals'],
  ['operations', 'Trip operations'], ['feedback', 'Feedback & complaints'], ['agents', 'B2B agents'], ['documents', 'Documents'], ['reports', 'Reports'], ['settings', 'Settings']
];
export const ACTIONS = ['view', 'create', 'edit', 'delete', 'export', 'approve'];
export const VISIBILITY = [['own', 'Own records'], ['team', 'Team records'], ['branch', 'Branch records'], ['all', 'All records']];
export const HIDDEN_GROUPS = [['cost', 'Cost price'], ['margin', 'Margin, markup & profit'], ['bank', 'Bank details'], ['identity', 'Passport & ID numbers'], ['contact', 'Customer mobile & email (masked)']];

export const EVENTS = [
  ['query.created', 'New query'], ['query.assigned', 'Query assigned'], ['query.stage_changed', 'Query stage changed'], ['query.won', 'Query won'], ['query.lost', 'Query lost'], ['query.idle', 'Query stuck in a stage'], ['query.sla_missed', 'First response missed'],
  ['itinerary.sent', 'Itinerary sent'], ['itinerary.viewed', 'Itinerary opened by customer'], ['itinerary.not_opened', 'Itinerary not opened in 24 hours'], ['itinerary.change_requested', 'Customer asked for changes'],
  ['quote.sent', 'Quote sent'], ['quote.accepted', 'Quote accepted'], ['quote.expiring', 'Quote about to expire'], ['quote.no_reply', 'No reply 3 days after quote sent'],
  ['booking.created', 'Booking confirmed'], ['booking.fully_paid', 'Booking fully paid'], ['booking.supplier_confirmed', 'All suppliers confirmed'], ['booking.vouchers_issued', 'Vouchers issued'], ['booking.cancelled', 'Booking cancelled'],
  ['payment.received', 'Payment received'], ['payment.due', 'Payment due'], ['trip.7_days', '7 days before travel'], ['trip.1_day', '1 day before travel'], ['trip.completed', 'Trip completed'],
  ['customer.birthday', 'Birthday'], ['customer.anniversary', 'Anniversary'], ['flight.changed', 'Flight time changed'], ['driver.assigned', 'Driver assigned'], ['feedback.received', 'Feedback received'], ['complaint.created', 'Complaint raised'], ['call.missed', 'Missed call']
];
export const WORKFLOW_ACTIONS = [['create_task', 'Create a task'], ['send_whatsapp', 'Send WhatsApp'], ['send_sms', 'Send SMS'], ['send_email', 'Send email'], ['assign', 'Assign the query'], ['update_stage', 'Move query to stage'], ['add_tag', 'Add a tag'], ['notify', 'Notify a person'], ['supplier_requests', 'Send supplier requests']];
export const BOOKING_STATUSES = [['created', 'Booking Created'], ['payment_pending', 'Payment Pending'], ['partially_paid', 'Partially Paid'], ['fully_paid', 'Fully Paid'], ['supplier_confirmed', 'Supplier Confirmed'], ['vouchers_issued', 'Vouchers Issued'], ['travelling', 'Travelling'], ['completed', 'Completed'], ['cancelled', 'Cancelled']];
export const SERVICE_TYPES = [['hotel', 'Hotel'], ['transfer', 'Transfer'], ['activity', 'Sightseeing / Activity'], ['flight', 'Flight'], ['train', 'Train'], ['cruise', 'Cruise'], ['visa', 'Visa'], ['insurance', 'Insurance'], ['guide', 'Guide'], ['meal', 'Meal'], ['esim', 'eSIM'], ['medical', 'Medical appointment'], ['other', 'Other']];
export const MEAL_PLANS = ['EP', 'CP', 'MAP', 'AP', 'All-Inclusive'];
export const LANGUAGES = [['en', 'English'], ['bn', 'বাংলা'], ['ne', 'नेपाली'], ['hi', 'हिन्दी'], ['es', 'Español'], ['fr', 'Français']];
export const MERGE_FIELDS = ['name', 'first_name', 'company', 'consultant', 'consultant_phone', 'query_ref', 'destination', 'itinerary_title', 'itinerary_link', 'quote_ref', 'valid_until', 'booking_ref', 'trip', 'start_date', 'amount', 'balance', 'due_date', 'payment_link', 'invoice_ref', 'receipt_ref', 'kit_link', 'pickup_time', 'pickup_place', 'driver', 'driver_phone', 'vehicle', 'feedback_link', 'review_link', 'portal_link', 'offer_code', 'otp', 'change_details'];
