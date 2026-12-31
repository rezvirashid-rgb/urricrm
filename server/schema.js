// Every table in one place. Column DSL: "name:type" with type
//   (none)=text  i=integer  n=number  b=boolean  j=json  e=encrypted text
// id, created_at and updated_at are added automatically.
// api:true exposes the table through the generic /api/r/:entity endpoints.

const T = (module, cols, opt = {}) => ({ module, cols, api: true, search: [], refs: {}, ...opt });
const internal = (cols, opt = {}) => ({ cols, api: false, search: [], refs: {}, ...opt });

export const tables = {
  // the answer to a save that carried a one-time key, kept for a day (server/once.js)
  once_keys: internal('scope status:i body'),
  // who was shown or given a traveller's passport or ID number (server/privacy.js)
  passport_views: internal('traveller_id:i user_id:i who how day'),
  // the public half of each person's passkeys (server/passkeys.js)
  passkeys: internal('user_id:i credential_id public_key counter:i transports:j name last_used_at'),
  layouts: internal('kind entity name user_id:i role_id:i version:i status content:j'),
  custom_lists: internal('name about fields:j view_roles:j edit_roles:j'),
  custom_records: internal('list_id:i name data:j created_by:i'),
  // ── Configuration ─────────────────────────────────────────────
  settings: internal('key value:j'),
  counters: internal('key value:i'),
  companies: T('settings', 'name legal_name tax_no address phone email website logo color', { search: ['name'] }),
  branches: T('settings', 'company_id:i name code city state country currency phone email address whatsapp_number timezone active:b', { search: ['name', 'city'], refs: { company_id: 'companies' }, readAll: true }),
  currencies: T('settings', 'code name symbol rate:n active:b', { search: ['code', 'name'], readAll: true, sort: 'code' }),
  exchange_rates: T('settings', 'code rate:n source date', { readOnly: true }),
  tax_rules: T('settings', 'name type region rate:n scope applies_to tax_on active:b notes', { search: ['name'], readAll: true }),
  // How single services are priced: the most exact rule for the service, buyer, price list and date wins.
  price_rules: T('settings', 'name type channel price_list date_from date_to markup_type markup_value:n per min_profit:n currency priority:i active:b notes', { search: ['name'], sort: 'type, channel, name' }),
  pipeline_stages: T('settings', 'name color position:i type max_days:i probability:i', { search: ['name'], readAll: true, sort: 'position' }),
  custom_fields: T('settings', 'entity key label type options:j required:b position:i formula ref hint', { search: ['label'], readAll: true, sort: 'position' }),
  templates: T('communication', 'name channel kind category language subject body approved:b provider_name active:b', { search: ['name', 'body'], readAll: true, sort: 'name' }),
  doc_templates: T('documents', 'type name title color logo header footer terms show_logo:b show_terms:b layout blocks:j trip_type is_default:b', { search: ['name'], readAll: true }),
  content_library: T('packages', 'type title city destination_id:i description image', { search: ['title', 'city'], refs: { destination_id: 'destinations' }, readAll: true }),
  destinations: T('packages', 'name country region lat:n lng:n image description featured:b', { search: ['name', 'country'], readAll: true, sort: 'name' }),

  // ── People ────────────────────────────────────────────────────
  users: T('staff', 'name email mobile password_hash role_id:i branch_id:i team_id:i manager_id:i designation department skills:j languages:j destinations:j senior:b active:b twofa_secret:e twofa_enabled:b must_change_password:b presence last_seen_at signature notification_prefs:j dashboard_layout:j pins:j ical_token lang dob address joined_on avatar_color support:b', {
    search: ['name', 'email', 'mobile'], refs: { role_id: 'roles', branch_id: 'branches', team_id: 'teams', manager_id: 'users' }, private: ['password_hash', 'twofa_secret', 'ical_token'], readAll: true, sort: 'name' }),
  roles: T('roles', 'name description permissions:j visibility hidden_fields:j dashboard system:b', { search: ['name'], readAll: true, sort: 'id' }),
  teams: T('staff', 'name branch_id:i lead_id:i department', { search: ['name'], refs: { branch_id: 'branches', lead_id: 'users' }, readAll: true, sort: 'name' }),
  sessions: internal('token_hash kind principal_id:i ip user_agent last_seen_at ended_at ended_reason confirmed_at'),
  login_history: T('tracking', 'user_id:i email ip user_agent success:b reason device alert', { private: ['device', 'alert'], search: ['email', 'ip'], refs: { user_id: 'users' }, readOnly: true }),
  otps: internal('kind identifier code_hash expires_at attempts:i used:b'),
  attendance: T('tracking', 'user_id:i date check_in check_out in_lat:n in_lng:n out_lat:n out_lng:n mode notes', { refs: { user_id: 'users' }, scope: { owner: 'user_id' }, sort: 'date desc', search: ['date'] }),
  visits: T('tracking', 'user_id:i type customer_id:i supplier_id:i place purpose check_in check_out lat:n lng:n outcome', { refs: { user_id: 'users', customer_id: 'customers', supplier_id: 'suppliers' }, scope: { owner: 'user_id' }, search: ['place', 'purpose'] }),
  leaves: T('tracking', 'user_id:i type from_date to_date reason status approver_id:i', { refs: { user_id: 'users', approver_id: 'users' }, scope: { owner: 'user_id' }, search: ['reason', 'type'] }),
  holidays: T('tracking', 'name date branch_id:i', { refs: { branch_id: 'branches' }, search: ['name'], sort: 'date', readAll: true }),
  targets: T('staff', 'scope user_id:i team_id:i branch_id:i period_type period metric value:n', { refs: { user_id: 'users', team_id: 'teams', branch_id: 'branches' }, search: ['period'], sort: 'period desc' }),
  incentive_rules: T('staff', 'name metric threshold:n kind value:n role_id:i period_type active:b', { refs: { role_id: 'roles' }, search: ['name'] }),
  audit_log: T('settings', 'user_id:i actor action entity entity_id:i summary changes:j ip chain', { refs: { user_id: 'users' }, search: ['summary', 'actor', 'entity'], readOnly: true }),

  // ── Sales ─────────────────────────────────────────────────────
  customers: T('customers', 'ref name type mobile email alt_mobile address city state country language opt_whatsapp:b opt_sms:b opt_email:b opt_voice:b tags:j segment dob anniversary loyalty_points:i referral_code referred_by:i tax_no company_id:i credit_limit:n credit_days:i billing_entities:j preferences:j owner_id:i branch_id:i source notes custom:j anonymised:b', {
    search: ['name', 'mobile', 'email', 'ref', 'city'], refs: { owner_id: 'users', branch_id: 'branches', company_id: 'customers', referred_by: 'customers' }, scope: { owner: 'owner_id', branch: 'branch_id' } }),
  travellers: T('customers', 'customer_id:i name relation gender dob nationality passport_no:e passport_issued passport_expiry id_type id_no:e meal seat room special_needs visa_records:j mobile email passport_place passport_with passport_since passport_booking_id:i custom:j', { search: ['name'], refs: { customer_id: 'customers' }, parent: ['customer_id', 'customers'] }),
  loyalty_tx: T('customers', 'customer_id:i points:i reason booking_id:i', { refs: { customer_id: 'customers', booking_id: 'bookings' }, parent: ['customer_id', 'customers'] }),
  queries: T('queries', 'ref customer_id:i name mobile email city state country language destinations:j travel_date travel_month flexible:b nights:i adults:i children:i child_ages infants:i budget_min:n budget_max:n currency hotel_category trip_type departure_city special_requests source campaign_id:i referrer landing_page_id:i package_id:i agent_id:i stage_id:i stage_since priority tags:j temperature score:i spam:b duplicate_of:i merged_into:i assigned_to:i team_id:i branch_id:i value:n lost_reason lost_notes first_response_at sla_due_at escalation_level:i closed_at custom:j', {
    search: ['name', 'mobile', 'email', 'ref', 'destinations'], refs: { customer_id: 'customers', assigned_to: 'users', team_id: 'teams', branch_id: 'branches', stage_id: 'pipeline_stages', package_id: 'packages', campaign_id: 'campaigns', agent_id: 'agents', duplicate_of: 'queries' }, scope: { owner: 'assigned_to', branch: 'branch_id' } }),
  assignments: T('queries', 'query_id:i from_user:i to_user:i by_user:i reason rule_id:i', { refs: { from_user: 'users', to_user: 'users', by_user: 'users', rule_id: 'assignment_rules', query_id: 'queries' }, readOnly: true, parent: ['query_id', 'queries'] }),
  assignment_rules: T('workflows', 'name priority:i active:b conditions:j strategy team_id:i user_ids:j match_language:b match_destination:b seniors_only:b skip_unavailable:b last_user_id:i', { refs: { team_id: 'teams' }, search: ['name'], sort: 'priority' }),
  tasks: T('tasks', 'title type notes query_id:i customer_id:i booking_id:i service_id:i supplier_id:i due_at remind_before:i priority assigned_to:i created_by:i status recurrence completed_at result reminded:b overdue_alerted:b calendar_uid custom:j', {
    search: ['title', 'notes'], refs: { query_id: 'queries', customer_id: 'customers', booking_id: 'bookings', supplier_id: 'suppliers', assigned_to: 'users', created_by: 'users' }, scope: { owner: 'assigned_to' }, sort: 'due_at' }),
  activities: internal('query_id:i customer_id:i booking_id:i supplier_id:i user_id:i type title body meta:j', { refs: { user_id: 'users' } }),
  documents: T('documents', 'name category entity_type entity_id:i path mime size:i version:i group_id:i expiry_date restricted_roles:j uploaded_by:i shared_with_customer:b expiry_alerted:b', { search: ['name', 'category'], refs: { uploaded_by: 'users' }, private: ['path'], noCreate: true }),

  // ── Product ───────────────────────────────────────────────────
  packages: T('packages', 'code name type destinations:j nights:i days:i themes:j categories:j options:j pricing:j inclusions:j exclusions:j highlights:j terms cancellation_policy:j payment_policy visa_info cover_image gallery:j videos:j seasons:j blackout:j price_lists:j markup_type markup_value:n currency tax_mode early_bird:j publish_web:b publish_agent:b slug seo_title seo_description valid_from valid_to status views:i version:i created_by:i packing:j', {
    search: ['name', 'code', 'destinations'], refs: { created_by: 'users' } }),
  package_versions: T('packages', 'package_id:i version:i snapshot:j user_id:i', { refs: { user_id: 'users' }, readOnly: true }),
  promo_codes: T('packages', 'code type value:n min_amount:n max_discount:n valid_from valid_to max_uses:i used:i active:b package_id:i', { search: ['code'], refs: { package_id: 'packages' } }),
  itineraries: T('itineraries', 'ref query_id:i customer_id:i agent_id:i package_id:i title destinations:j start_date nights:i adults:i children:i infants:i child_ages cover_image options:j currency markup_type markup_value:n discount:n tax_mode tax_scope show_breakup:b inclusions:j exclusions:j terms notes status is_template:b trip_type language share_token share_password share_expires_at share_enabled:b shared_at version:i accepted_option owner_id:i branch_id:i reminder_sent:b', {
    search: ['title', 'ref', 'destinations'], refs: { query_id: 'queries', customer_id: 'customers', owner_id: 'users', branch_id: 'branches', agent_id: 'agents' }, scope: { owner: 'owner_id', branch: 'branch_id' }, private: ['share_password'] }),
  itinerary_versions: T('itineraries', 'itinerary_id:i version:i snapshot:j user_id:i', { refs: { user_id: 'users' }, readOnly: true, parent: ['itinerary_id', 'itineraries'] }),
  link_views: T('itineraries', 'itinerary_id:i visitor seconds:i ip user_agent last_ping_at', { readOnly: true, parent: ['itinerary_id', 'itineraries'] }),
  quotes: T('quotes', 'ref query_id:i customer_id:i agent_id:i itinerary_id:i version:i option_name title status valid_until currency fx_rate:n pax:i cost_total:n sell_total:n discount:n tax_total:n grand_total:n margin:n margin_pct:n taxes:j snapshot:j template_id:i terms notes sent_at viewed_at decided_at reject_reason owner_id:i branch_id:i expiry_reminded:b no_reply_flagged:b custom:j', {
    search: ['ref', 'title'], refs: { query_id: 'queries', customer_id: 'customers', itinerary_id: 'itineraries', owner_id: 'users', branch_id: 'branches', agent_id: 'agents' }, scope: { owner: 'owner_id', branch: 'branch_id' } }),

  // ── Inventory ─────────────────────────────────────────────────
  hotels: T('hotels', 'name star:i category city destination_id:i address lat:n lng:n amenities:j photos:j description contacts:j preferred:b supplier_id:i check_in_time check_out_time weekend_nights:j active:b source checked_on phone email website', { search: ['name', 'city'], refs: { destination_id: 'destinations', supplier_id: 'suppliers' }, sort: 'preferred desc, checked_on asc, name' }),
  room_types: T('hotels', 'hotel_id:i name max_adults:i max_children:i total_rooms:i description', { refs: { hotel_id: 'hotels' }, search: ['name'] }),
  hotel_rates: T('hotels', 'hotel_id:i room_type_id:i meal_plan season kind date_from date_to weekday_rate:n weekend_rate:n extra_adult:n child_with_bed:n child_no_bed:n min_stay:i currency expiry_alerted:b', { refs: { hotel_id: 'hotels', room_type_id: 'room_types' }, search: ['season'], sort: 'date_from' }),
  allotments: T('hotels', 'hotel_id:i room_type_id:i date total:i used:i release_days:i stop_sell:b', { refs: { hotel_id: 'hotels', room_type_id: 'room_types' }, sort: 'date' }),
  contracts: T('suppliers', 'supplier_id:i hotel_id:i title kind valid_from valid_to terms document_id:i expiry_alerted:b', { refs: { supplier_id: 'suppliers', hotel_id: 'hotels' }, search: ['title'] }),
  vehicle_types: T('transport', 'name seats:i luggage:i image description', { search: ['name'], readAll: true }),
  vehicles: T('transport', 'vehicle_type_id:i name reg_no ownership supplier_id:i seats:i insurance_expiry permit_expiry active:b', { search: ['name', 'reg_no'], refs: { vehicle_type_id: 'vehicle_types', supplier_id: 'suppliers' } }),
  transport_rates: T('transport', 'name kind vehicle_type_id:i from_place to_place city rate:n per_km:n min_km:n supplier_id:i currency valid_from valid_to', { search: ['name', 'from_place', 'to_place', 'city'], refs: { vehicle_type_id: 'vehicle_types', supplier_id: 'suppliers' } }),
  drivers: T('transport', 'name mobile licence_no licence_expiry languages:j supplier_id:i active:b notes job_token', { private: ['job_token'], search: ['name', 'mobile'], refs: { supplier_id: 'suppliers' } }),
  guides: T('transport', 'name mobile languages:j city daily_rate:n currency supplier_id:i active:b job_token', { private: ['job_token'], search: ['name', 'city'], refs: { supplier_id: 'suppliers' } }),
  allocations: T('transport', 'booking_id:i service_id:i vehicle_id:i driver_id:i guide_id:i date_from date_to pickup_time pickup_place notes details_sent:b job_sent_at driver_status guide_status job_log:j', { refs: { booking_id: 'bookings', vehicle_id: 'vehicles', driver_id: 'drivers', guide_id: 'guides' }, sort: 'date_from' }),
  sightseeing: T('activities', 'name destination_id:i city category description duration timings inclusions:j photos:j shared_adult:n shared_child:n shared_infant:n private_price:n private_max:i seasons:j slots:j addons:j supplier_id:i currency active:b', { search: ['name', 'city'], refs: { destination_id: 'destinations', supplier_id: 'suppliers' } }),
  departures: T('departures', 'package_id:i name start_date end_date seats:i price:n currency leader_id:i guide_id:i status notes leader_name leader_mobile leader_token leader_seen_at pack min_people:i decide_by decision decided_by:i decided_at decision_note name_change_by costs:j bus:j', { refs: { package_id: 'packages', leader_id: 'users', guide_id: 'guides' }, search: ['name'], sort: 'start_date', private: ['leader_token', 'costs'] }),
  group_people: internal('departure_id:i booking_id:i key seat bus:i room share:b guardian relation checks:j', { refs: { departure_id: 'departures', booking_id: 'bookings' } }),
  group_stays: internal('departure_id:i city hotel from_date to_date phone notes numbers:j', { refs: { departure_id: 'departures' } }),
  travel_policies: internal('company_id:i approval max_trip:n max_hotel:n currency advance_days:i cabin approver_name approver_email approver_mobile notes form_token', { refs: { company_id: 'customers' } }),
  cost_centres: internal('company_id:i code name budget:n approver_name approver_email approver_mobile active:b', { refs: { company_id: 'customers' } }),
  trip_requests: internal('company_id:i cost_centre_id:i name email mobile from_city destination start_date end_date needs:j purpose estimate:n hotel_budget:n currency cabin warnings:j status token asked_by decided_by decided_at answer query_id:i booking_id:i reminded_on', { refs: { company_id: 'customers', cost_centre_id: 'cost_centres', query_id: 'queries', booking_id: 'bookings' } }),
  events: internal('name company_id:i venue city start_date end_date start_time capacity:i closes_on about programme ask_hotel:b ask_meal:b questions:j token door_token status owner_id:i reminded:b', { refs: { company_id: 'customers', owner_id: 'users' } }),
  delegates: internal('event_id:i name email mobile company job meal needs hotel:b answers:j token status added_by checked_in_at checked_in_by removed_at', { refs: { event_id: 'events' } }),
  treks: internal('booking_id:i departure_id:i region route:j permits:j notes', { refs: { booking_id: 'bookings', departure_id: 'departures' } }),
  health_forms: internal('token trek_id:i booking_id:i traveller_id:i status sent_at signed_at signature:e answers:e risky:b insurer policy_no:e rescue_phone:e cover_m:i valid_to rescue:b review review_note:e reviewed_by:i removed_at', { refs: { trek_id: 'treks', booking_id: 'bookings', traveller_id: 'travellers', reviewed_by: 'users' } }),
  crew_pay: internal('trek_id:i name role mobile days:n daily:n tips:n advance:n currency insured:b insurance_no load_kg:n status paid_on expense_ids:j', { refs: { trek_id: 'treks' } }),
  gear: internal('name size qty:i day_price:n deposit:n currency notes active:b'),
  gear_loans: internal('gear_id:i booking_id:i name mobile qty:i from_date to_date price:n deposit:n currency status charged:b returned_on lost:i kept:n note', { refs: { gear_id: 'gear', booking_id: 'bookings' } }),
  gear_cash: internal('loan_id:i amount:n currency mode date recorded_by:i branch_id:i', { refs: { loan_id: 'gear_loans', recorded_by: 'users', branch_id: 'branches' } }),
  visa_batches: internal('departure_id:i name country supplier_id:i sent_on status reference notes', { refs: { departure_id: 'departures', supplier_id: 'suppliers' } }),
  departure_seats: T('departures', 'departure_id:i booking_id:i customer_id:i name mobile seats:i status hold_until rooming:j notes', { refs: { departure_id: 'departures', booking_id: 'bookings', customer_id: 'customers' }, search: ['name'], noCreate: true }),
  tickets: T('flights', 'booking_id:i service_id:i kind carrier number from_place to_place departs_at arrives_at pnr ticket_no travel_class baggage passengers:j fare:n cost:n currency supplier_id:i status document_id:i air_block_id:i provider_order_id time_limit refund_expected:n refund_received:n credit_id:i custom:j', { refs: { booking_id: 'bookings', supplier_id: 'suppliers', air_block_id: 'air_blocks' }, search: ['pnr', 'carrier', 'number'] }),
  air_blocks: T('flights', 'airline flight_no from_place to_place departs_at arrives_at seats:i sold:i cost:n fare:n currency release_date supplier_id:i pnr', { refs: { supplier_id: 'suppliers' }, search: ['airline', 'flight_no', 'pnr'] }),
  visa_requirements: T('visa', 'country nationality visa_type documents:j processing_days:i fee:n service_charge:n currency validity notes publish_web:b', { search: ['country', 'visa_type', 'nationality'] }),
  visa_applications: T('visa', 'booking_id:i service_id:i customer_id:i traveller_id:i requirement_id:i country visa_type status checklist:j appointment_at appointment_reminded:b submitted_on decided_on fee:n service_charge:n currency visa_no valid_to notes batch_id:i custom:j', { refs: { booking_id: 'bookings', customer_id: 'customers', traveller_id: 'travellers', requirement_id: 'visa_requirements', batch_id: 'visa_batches' }, search: ['country', 'visa_no'] }),
  passport_moves: internal('traveller_id:i customer_id:i booking_id:i from_place place person date notes user_id:i batch', { refs: { traveller_id: 'travellers', customer_id: 'customers', booking_id: 'bookings', user_id: 'users' } }),
  insurance_plans: T('visa', 'name insurer region coverage premiums:j currency supplier_id:i active:b', { refs: { supplier_id: 'suppliers' }, search: ['name', 'insurer'] }),
  insurance_policies: T('visa', 'booking_id:i traveller_id:i plan_id:i policy_no premium:n currency from_date to_date document_id:i status', { refs: { booking_id: 'bookings', traveller_id: 'travellers', plan_id: 'insurance_plans' }, search: ['policy_no'] }),
  suppliers: T('suppliers', 'name type contacts:j email mobile city country tax_no bank_details:e payment_terms_days:i preferred:b blacklisted:b portal_enabled:b portal_password rating:n currency notes website address lat:n lng:n source checked_on status active:b custom:j', { search: ['name', 'email', 'city', 'country', 'type'], private: ['portal_password'], sort: 'preferred desc, checked_on asc, name' }),

  // ── Bookings & operations ─────────────────────────────────────
  // What each vendor charges for a service, so several vendors can be compared for the same thing.
  api_keys: internal('name prefix hash scopes:j events_url events_secret active:b last_used created_by:i'),
  rate_requests: internal('supplier_id:i rate_id:i data:j note status reason decided_by:i decided_at', { refs: { supplier_id: 'suppliers' } }),
  vendor_rates: T('suppliers', 'supplier_id:i type ref_id:i title city from_place to_place carrier travel_class trip room_type_id:i meal_plan unit cost:n child_cost:n infant_cost:n pass_through:n currency valid_from valid_to processing_days:i cancellation_policy:j notes active:b', { refs: { supplier_id: 'suppliers', room_type_id: 'room_types' }, search: ['title', 'city', 'from_place', 'to_place', 'carrier'], sort: 'type, title' }),
  bookings: T('bookings', 'ref kind price_view query_id:i quote_id:i itinerary_id:i package_id:i departure_id:i customer_id:i company_id:i cost_centre_id:i agent_id:i owner_id:i branch_id:i title destinations:j source status payment_status supplier_status start_date end_date adults:i children:i infants:i currency fx_rate:n sell_total:n discount:n taxes:j tax_total:n grand_total:n cost_total:n commission_total:n paid_total:n refunded_total:n payment_plan:j cancellation_policy:j cancellation_charge:n cancelled_at cancel_reason snapshot:j signup_id:i kit_token travel_kit_sent:b day_before_sent:b feedback_sent:b emergency_contact notes custom:j account_closed_at plan:j', {
    search: ['ref', 'title', 'destinations'], refs: { customer_id: 'customers', query_id: 'queries', quote_id: 'quotes', itinerary_id: 'itineraries', package_id: 'packages', departure_id: 'departures', agent_id: 'agents', owner_id: 'users', branch_id: 'branches' }, scope: { owner: 'owner_id', branch: 'branch_id' }, noCreate: true }),
  booking_travellers: T('bookings', 'booking_id:i traveller_id:i lead:b room', { refs: { booking_id: 'bookings', traveller_id: 'travellers' }, parent: ['booking_id', 'bookings'] }),
  booking_services: T('bookings', 'booking_id:i day:i type title date end_date supplier_id:i ref_id:i params:j details city cost:n sell:n currency net_cost:n net_currency pass_through:n discount:n taxes:j tax_total:n total:n cancellation_policy:j cancel_charge:n cancel_cost:n cancelled_at status confirmation_no requested_at responded_at reminded:b reject_reason voucher_no voucher_issued_at inventory_held:b notes_customer notes_internal recheck_token recheck_status recheck_sent_at recheck_at recheck_note lost_cost:n', { refs: { booking_id: 'bookings', supplier_id: 'suppliers' }, parent: ['booking_id', 'bookings'], sort: 'date', noCreate: true, private: ['recheck_token'] }),
  booking_changes: T('bookings', 'booking_id:i type summary before:j after:j delta:n user_id:i', { refs: { user_id: 'users' }, readOnly: true, parent: ['booking_id', 'bookings'] }),
  // Sales being prepared: what was asked for and the vendor picked for each line. Prices are worked out again each time.
  sales: T('bookings', 'ref customer_id:i agent_id:i query_id:i owner_id:i branch_id:i title adults:i children:i infants:i currency lines:j price_view package_price:n discount:n sell_total:n grand_total:n start_date status lead_name lead_mobile lead_email traveller_ids:j booking_id:i notes', { search: ['ref', 'title', 'lead_name'], refs: { customer_id: 'customers', agent_id: 'agents', owner_id: 'users', branch_id: 'branches', booking_id: 'bookings' }, scope: { owner: 'owner_id', branch: 'branch_id' }, noCreate: true, readOnly: true }),
  checklist_items: T('operations', 'booking_id:i service_id:i label category done:b done_by:i done_at due_date', { refs: { booking_id: 'bookings', done_by: 'users' }, sort: 'id' }),
  trip_issues: T('operations', 'booking_id:i title description severity status reported_by assigned_to:i resolution resolved_at sos_id:i', { refs: { booking_id: 'bookings', assigned_to: 'users' }, search: ['title'] }),
  emergency_contacts: T('operations', 'name role mobile city country destination_id:i available', { refs: { destination_id: 'destinations' }, search: ['name', 'city', 'country'] }),
  feedback: T('feedback', 'booking_id:i customer_id:i token overall:i hotel:i transport:i guide:i service:i comment submitted_at review_requested:b supplier_ratings:j publish_ok:b public_name review_status review_reply review_reason no_offer', { refs: { booking_id: 'bookings', customer_id: 'customers' }, search: ['comment'], readOnly: true }),
  complaints: T('feedback', 'ref kind booking_id:i customer_id:i supplier_id:i assigned_to:i title description priority status due_at escalated:b resolution closed_at channel queue_id:i conversation_id:i agent_id:i rating:i rating_comment rating_token rated_at chat_room_id:i', { refs: { booking_id: 'bookings', customer_id: 'customers', supplier_id: 'suppliers', assigned_to: 'users' }, private: ['rating_token'], search: ['ref', 'title'] }),

  // ── Finance ───────────────────────────────────────────────────
  invoices: T('finance', 'ref type booking_id:i customer_id:i agent_id:i date due_date items:j subtotal:n discount:n taxes:j tax_total:n total:n currency fx_rate:n status notes related_id:i owner_id:i branch_id:i billing_entity', { search: ['ref'], refs: { booking_id: 'bookings', customer_id: 'customers', agent_id: 'agents', branch_id: 'branches' }, scope: { owner: 'owner_id', branch: 'branch_id' }, noCreate: true }),
  payment_schedules: T('finance', 'booking_id:i label due_date amount:n paid:n status reminded_at', { refs: { booking_id: 'bookings' }, parent: ['booking_id', 'bookings'], sort: 'due_date' }),
  payments: T('finance', 'ref direction booking_id:i customer_id:i agent_id:i amount:n currency fx_rate:n mode reference gateway gateway_id status date notes reconciled:b owner_id:i branch_id:i recorded_by:i payer_name paid_rate:n fx_diff:n local_amount:n local_currency payer_id:i claim_id:i', { search: ['ref', 'reference'], refs: { booking_id: 'bookings', customer_id: 'customers', agent_id: 'agents', recorded_by: 'users', branch_id: 'branches' }, scope: { owner: 'owner_id', branch: 'branch_id' }, noCreate: true }),
  payment_links: T('finance', 'token booking_id:i payer_id:i customer_id:i agent_id:i purpose amount:n currency description status expires_at gateway gateway_id paid_at payment_id:i credit_id:i', { refs: { booking_id: 'bookings', customer_id: 'customers' }, noCreate: true, search: ['token', 'description'] }),
  refunds: T('finance', 'booking_id:i service_id:i customer_id:i amount:n currency reason keep_price:b status approval_id:i payment_id:i processed_at', { refs: { booking_id: 'bookings', customer_id: 'customers' }, noCreate: true }),
  supplier_bills: T('finance', 'supplier_id:i booking_id:i service_id:i bill_no amount:n tax:n paid:n currency fx_rate:n due_date status document_id:i notes claimed:n claimed_at tax_checked:b', { refs: { supplier_id: 'suppliers', booking_id: 'bookings' }, search: ['bill_no'], sort: 'due_date' }),
  supplier_payments: T('finance', 'bill_id:i supplier_id:i amount:n currency fx_rate:n date mode reference recorded_by:i reconciled:b booked_rate:n fx_diff:n local_amount:n local_currency run_id:i credit_id:i', { refs: { supplier_id: 'suppliers', bill_id: 'supplier_bills', recorded_by: 'users' }, noCreate: true }),
  expenses: T('finance', 'booking_id:i branch_id:i category description amount:n currency fx_rate:n date mode recorded_by:i campaign_id:i supplier_id:i payment_id:i', { refs: { booking_id: 'bookings', branch_id: 'branches', recorded_by: 'users', campaign_id: 'campaigns', supplier_id: 'suppliers' }, search: ['category', 'description'] }),
  commissions: T('finance', 'kind agent_id:i user_id:i booking_id:i base:n rate:n amount:n currency status paid_on reference period mode to_wallet:b', { refs: { agent_id: 'agents', user_id: 'users', booking_id: 'bookings' } }),
  bank_transactions: T('finance', 'date description reference amount:n currency balance:n matched_type matched_id:i status', { search: ['description', 'reference'], sort: 'date desc' }),

  // Where the money is. A vendor account is money we keep with a vendor and spend by booking.
  rfqs: internal('ref type title details city date end_date adults:i children:i infants:i qty:i currency deadline query_id:i itinerary_id:i booking_id:i status owner_id:i chosen_id:i why closed_at', { refs: { query_id: 'queries', itinerary_id: 'itineraries', booking_id: 'bookings', owner_id: 'users' } }),
  carts: internal('token package_id:i name mobile email data:j total:n currency status last_at reminders:i query_id:i booking_id:i opened_at', { refs: { package_id: 'packages', query_id: 'queries', booking_id: 'bookings' } }),
  price_alerts: internal('token package_id:i name mobile email price:n currency status told:i told_at', { refs: { package_id: 'packages' } }),
  group_signups: internal('token manage_token title package_id:i departure_id:i tier date organiser organiser_mobile organiser_email note max_people:i min_people:i closes_on status owner_id:i', { refs: { package_id: 'packages', departure_id: 'departures', owner_id: 'users' } }),
  credits: internal('token code kind amount:n left:n currency customer_id:i to_name to_email to_mobile message reason booking_id:i refund_id:i payment_id:i status paid_at expires_on cancelled_left:n issued_by:i', { refs: { customer_id: 'customers', booking_id: 'bookings' } }),
  credit_uses: internal('credit_id:i booking_id:i payment_id:i amount:n booked:n currency', { refs: { credit_id: 'credits', booking_id: 'bookings' } }),
  trip_accounts: internal('booking_id:i status closed_at closed_by:i note planned:j actual:j open_points:j currency fx_rate:n profit_base:n reopened_at reopened_by:i reopen_reason', { refs: { booking_id: 'bookings' } }),
  claims: internal('ref kind audience booking_id:i customer_id:i traveller_id:i supplier_id:i title description happened_on deadline amount:n agreed:n received:n kept:n passed:n received_by currency fx_rate:n their_ref papers:j status sent_on finished_at payment_id:i assigned_to:i started_by', { refs: { booking_id: 'bookings', customer_id: 'customers', traveller_id: 'travellers', supplier_id: 'suppliers', assigned_to: 'users' } }),
  offers: internal('token booking_id:i customer_id:i complaint_id:i kind amount:n currency message status approval_id:i made_by:i sent_at expires_on answered_at answer credit_id:i refund_id:i', { refs: { booking_id: 'bookings', customer_id: 'customers' } }),
  albums: internal('token booking_id:i departure_id:i title open:b guests_add:b until names:j sent_at', { refs: { booking_id: 'bookings', departure_id: 'departures' } }),
  sos_alerts: internal('booking_id:i kind name mobile message lat:n lng:n place_at status alerts:i last_alert_at accepted_by:i accepted_at closed_at note', { refs: { booking_id: 'bookings', accepted_by: 'users' } }),
  flight_changes: internal('booking_id:i ticket_id:i old_departs old_arrives departs_at arrives_at cancelled:b reason effects:j message status changed_by:i', { refs: { booking_id: 'bookings' } }),
  shared_costs: internal('booking_id:i who what amount:n currency', { refs: { booking_id: 'bookings' } }),
  roll_calls: internal('departure_id:i title total:i here:i missing:j by', { refs: { departure_id: 'departures' } }),
  leader_posts: internal('departure_id:i kind text by', { refs: { departure_id: 'departures' } }),
  leader_expenses: internal('departure_id:i description category amount:n currency date document_id:i status reason expense_ids:j by decided_by:i decided_at', { refs: { departure_id: 'departures' } }),
  payers: internal('booking_id:i name mobile email share:n paid:n lead:b token seen_at reminded_at', { refs: { booking_id: 'bookings' } }),
  payment_proofs: internal('ref booking_id:i payer_id:i agent_id:i customer_id:i amount:n currency mode reference date document_id:i status source sent_by note reason payment_id:i decided_by:i decided_at', { refs: { booking_id: 'bookings', agent_id: 'agents', customer_id: 'customers', decided_by: 'users' } }),
  change_requests: internal('ref booking_id:i customer_id:i agent_id:i kind details:j note quote:j offer:j status answer asked_by decided_by:i decided_at', { refs: { booking_id: 'bookings', customer_id: 'customers', agent_id: 'agents', decided_by: 'users' } }),
  signatures: internal('booking_id:i customer_id:i token status name signed_at sent_at text version total:n currency via', { refs: { booking_id: 'bookings' } }),
  rfq_replies: internal('rfq_id:i supplier_id:i token status amount:n currency per total:n details valid_until reason seen_at replied_at entered_by:i reminded:b', { refs: { supplier_id: 'suppliers' } }),
  pay_runs: internal('ref status currency account_id:i lines:j total:n count:i pay_on notes reference mode approval_id:i created_by:i paid_by:i paid_at account_amount:n fee:n told_at', { refs: { account_id: 'money_accounts', created_by: 'users', paid_by: 'users' } }),
  vendor_credits: internal('ref supplier_id:i booking_id:i service_id:i bill_id:i amount:n used:n lost:n currency fx_rate:n reason status due_date late_on created_by:i closed_at', { refs: { supplier_id: 'suppliers', booking_id: 'bookings', service_id: 'booking_services', bill_id: 'supplier_bills', created_by: 'users' } }),
  vendor_credit_uses: internal('credit_id:i supplier_id:i booking_id:i kind amount:n currency fx_rate:n fx_diff:n local_amount:n local_currency date mode reference bill_id:i notes recorded_by:i', { refs: { credit_id: 'vendor_credits', supplier_id: 'suppliers', bill_id: 'supplier_bills', recorded_by: 'users' } }),
  vendor_statements: internal('supplier_id:i name date_from date_to currency lines:j extra:j summary:j status checked_by:i', { refs: { supplier_id: 'suppliers', checked_by: 'users' } }),
  money_accounts: T('finance', 'name kind currency branch_id:i keeper_id:i supplier_id:i account_no modes:j opening:n opening_date low_at:n overdraft:n count_daily:b closed_to low_alerted:b reminded_on notes active:b', { search: ['name', 'account_no'], refs: { branch_id: 'branches', keeper_id: 'users', supplier_id: 'suppliers' }, scope: { owner: 'keeper_id', branch: 'branch_id', orNull: true }, sort: 'id' }),
  money_moves: internal('account_id:i date dated amount:n kind text reference source_type source_id:i booking_id:i pair_id:i user_id:i', { refs: { account_id: 'money_accounts', booking_id: 'bookings', user_id: 'users' } }),
  day_closes: internal('account_id:i date expected:n counted:n difference:n notes user_id:i move_id:i previous', { refs: { account_id: 'money_accounts', user_id: 'users' } }),

  // ── Communication ─────────────────────────────────────────────
  channel_accounts: T('communication', 'channel name identifier phone_number_id branch_id:i department active:b is_default:b', { refs: { branch_id: 'branches' }, search: ['name', 'identifier'], readAll: true }),
  conversations: T('communication', 'channel account_id:i address name customer_id:i query_id:i supplier_id:i assigned_to:i last_message last_at last_inbound_at unread:i bot_state:j status agent_id:i driver_id:i guide_id:i queue_id:i priority case_id:i waiting_since reply_due_at reply_late:b away_at', { refs: { customer_id: 'customers', query_id: 'queries', assigned_to: 'users', account_id: 'channel_accounts', queue_id: 'queues' }, search: ['name', 'address', 'last_message'], scope: { owner: 'assigned_to', orNull: true }, noCreate: true, sort: 'last_at desc' }),
  messages: T('communication', 'conversation_id:i channel direction address name subject body media:j cc message_id in_reply_to refs html status provider provider_id error query_id:i customer_id:i booking_id:i supplier_id:i user_id:i template_id:i campaign_id:i trigger_id:i token opened_at open_count:i clicked_at click_count:i delivered_at read_at replied_at send_at', { refs: { user_id: 'users', customer_id: 'customers', campaign_id: 'campaigns' }, search: ['address', 'subject', 'body'], readOnly: true }),
  calls: T('communication', 'channel direction customer_id:i query_id:i booking_id:i user_id:i number status started_at answered_at ended_at duration:i outcome notes recording_id:i provider provider_id ivr_choice case_id:i say', { refs: { user_id: 'users', customer_id: 'customers', query_id: 'queries' }, search: ['number', 'notes'], scope: { owner: 'user_id', orNull: true }, noCreate: true }),
  // Support desk: who answers what, and notes that only staff can ever see.
  queues: T('settings', 'name stakeholder channel language keywords branch_id:i department members:j position:i active:b', { search: ['name', 'keywords'], refs: { branch_id: 'branches' }, readAll: true, sort: 'position' }),
  conversation_notes: internal('conversation_id:i chat_room_id:i user_id:i body mentions:j'),
  // The chat inside the product. Kept apart from conversations, so nothing here can be sent out or listed by mistake.
  // A manager's score of one call or chat. The person scored sees their own.
  qa_scores: internal('agent_id:i kind ref_id:i answers:j total:i comment by_id:i'),
  // What the agency wants the assistant to know, and a record of every use of the AI.
  help_articles: T('settings', 'title body keywords active:b', { search: ['title', 'keywords'], sort: 'title' }),
  ai_log: internal('kind call_id:i conversation_id:i user_id:i question answer outcome model tokens_in:i tokens_out:i cost:n'),
  // Each person's number on the office phone server.
  sip_extensions: internal('user_id:i ext secret'),
  // Someone chatting on the website. Only a hash of their key is kept.
  web_visitors: internal('token_hash address name email mobile conversation_id:i seen_at emailed_at'),
  // A mailbox the agency reads and sends from. Kept apart from channel_accounts, which every user can read.
  mail_accounts: internal('account_id:i smtp_host smtp_port:i imap_host imap_port:i user password signature queue_id:i members:j enquiries:b last_uid:i last_error checked_at'),
  chat_rooms: internal('kind booking_id:i departure_id:i title status queue_id:i priority assigned_to:i waiting_since reply_due_at reply_late:b away_at case_id:i last_message last_at created_by:i'),
  chat_members: internal('room_id:i kind ref_id:i name role joined_id:i read_id:i seen_at alerted_at left_at'),
  chat_messages: internal('room_id:i member_id:i body document_id:i auto:b'),
  triggers: T('workflows', 'name event channels:j template_wa:i template_sms:i template_email:i active:b system:b delay_minutes:i', { search: ['name', 'event'], sort: 'id' }),
  workflows: T('workflows', 'name event conditions:j actions:j delay_minutes:i active:b runs:i last_run_at', { search: ['name', 'event'], sort: 'id' }),
  jobs: internal('kind run_at payload:j status attempts:i error dedupe_key'),
  approvals: T('approvals', 'type entity entity_id:i title amount:n percent:n details:j requested_by:i status level:i levels:j history:j decided_at escalated:b booking_id:i', { refs: { requested_by: 'users' }, search: ['title', 'type'], noCreate: true }),
  notifications: internal('user_id:i type title body link read:b'),
  push_subscriptions: internal('user_id:i endpoint subscription:j'),

  // ── Marketing ─────────────────────────────────────────────────
  segments: T('marketing', 'name description filters:j', { search: ['name'] }),
  campaigns: T('marketing', 'name channel segment_id:i template_id:i subject body status schedule_at sent_at spend:n currency source utm sent:i total:i kind', { refs: { segment_id: 'segments', template_id: 'templates' }, search: ['name'] }),
  sequences: T('marketing', 'name audience active:b steps:j', { search: ['name'] }),
  enrolments: T('marketing', 'sequence_id:i query_id:i customer_id:i step:i next_at status asked:b', { refs: { sequence_id: 'sequences', query_id: 'queries', customer_id: 'customers' }, readOnly: true }),
  landing_pages: T('marketing', 'slug title headline subheadline hero_image body fields:j campaign_id:i package_id:i button_text thank_you active:b views:i submissions:i', { refs: { campaign_id: 'campaigns', package_id: 'packages' }, search: ['title', 'slug'] }),
  ad_spend: T('marketing', 'source campaign_id:i month amount:n currency', { refs: { campaign_id: 'campaigns' }, search: ['source'] }),

  // ── Partners ──────────────────────────────────────────────────
  agents: T('agents', 'ref company contact_name email mobile city country password_hash status kyc:j markup_type markup_value:n commission_slabs:j price_list credit_limit:n wallet_balance:n currency branding:j parent_id:i manager_id:i branch_id:i notes link_token custom:j', { search: ['company', 'contact_name', 'email', 'ref'], refs: { parent_id: 'agents', manager_id: 'users', branch_id: 'branches' }, private: ['password_hash', 'link_token'], scope: { owner: 'manager_id', branch: 'branch_id' } }),
  wallet_tx: T('agents', 'agent_id:i type amount:n balance:n booking_id:i reference notes mode', { refs: { agent_id: 'agents', booking_id: 'bookings' }, noCreate: true }),

  // ── Reports ───────────────────────────────────────────────────
  report_defs: T('reports', 'name entity fields:j filters:j group_by aggregate aggregate_field chart user_id:i shared:b', { search: ['name'], refs: { user_id: 'users' } }),
  report_schedules: T('reports', 'name report params:j format frequency hour:i recipients:j active:b last_sent_at user_id:i', { search: ['name'], refs: { user_id: 'users' } }),
  daily_flags: internal('key')
};

// Columns used as the display label when a table is referenced by another one.
export const labelColumn = {
  customers: 'name', users: 'name', queries: 'ref', bookings: 'ref', quotes: 'ref', itineraries: 'title', invoices: 'ref', currencies: 'code',
  agents: 'company', queues: 'name', contracts: 'title', air_blocks: 'flight_no', supplier_bills: 'bill_no', visa_requirements: 'country', landing_pages: 'title'
};

export const uniqueIndexes = {
  settings: ['key'], counters: ['key'], daily_flags: ['key'], currencies: ['code'], users: ['email'], allotments: ['room_type_id, date'],
  packages: ['slug'], landing_pages: ['slug'], agents: ['email'], promo_codes: ['code']
};
export const indexes = {
  queries: ['customer_id', 'assigned_to', 'stage_id', 'mobile', 'email', 'created_at'], customers: ['mobile', 'email'], messages: ['conversation_id', 'customer_id', 'query_id', 'status', 'token', 'provider_id', 'message_id'],
  activities: ['query_id', 'customer_id', 'booking_id'], bookings: ['customer_id', 'start_date', 'status', 'query_id', 'company_id'], booking_services: ['booking_id', 'supplier_id', 'recheck_token'], vendor_rates: ['type, ref_id', 'supplier_id'], payments: ['booking_id'], passport_moves: ['traveller_id', 'batch'], rate_requests: ['supplier_id, status'], payers: ['booking_id', 'token'], payment_proofs: ['status', 'booking_id'], change_requests: ['status', 'booking_id'], signatures: ['token', 'booking_id'], sos_alerts: ['status', 'booking_id'], trip_accounts: ['booking_id'], claims: ['booking_id', 'status'], offers: ['token', 'booking_id'], albums: ['token', 'booking_id', 'departure_id'], carts: ['token', 'status, last_at'], price_alerts: ['token', 'status'], group_signups: ['token', 'manage_token'], credits: ['code', 'token', 'customer_id', 'status'], credit_uses: ['credit_id', 'booking_id'], flight_changes: ['booking_id'], shared_costs: ['booking_id'], roll_calls: ['departure_id'], leader_posts: ['departure_id'], leader_expenses: ['departure_id'], departures: ['leader_token'], rfq_replies: ['rfq_id', 'supplier_id', 'token'], vendor_credits: ['supplier_id, status', 'booking_id'], vendor_credit_uses: ['credit_id', 'booking_id'], supplier_bills: ['supplier_id, status', 'booking_id'], supplier_payments: ['bill_id', 'supplier_id'], exchange_rates: ['code, date'], allocations: ['booking_id'], money_moves: ['account_id, date', 'source_type, source_id'],
  travel_policies: ['company_id', 'form_token'], cost_centres: ['company_id'], trip_requests: ['company_id', 'token', 'query_id', 'booking_id'], events: ['token', 'door_token'], delegates: ['event_id', 'token'],
  treks: ['booking_id', 'departure_id'], health_forms: ['token', 'trek_id', 'booking_id'], crew_pay: ['trek_id'], gear_loans: ['gear_id, status', 'booking_id'], gear_cash: ['loan_id'],
  group_people: ['departure_id', 'booking_id'], group_stays: ['departure_id'], visa_batches: ['departure_id'], visa_applications: ['booking_id', 'batch_id'],
  once_keys: ['scope'], passport_views: ['traveller_id'], passkeys: ['credential_id', 'user_id'], tasks: ['assigned_to', 'due_at', 'status'], notifications: ['user_id, read'], jobs: ['status, run_at', 'dedupe_key'], sessions: ['token_hash'], documents: ['entity_type, entity_id'],
  itineraries: ['share_token', 'query_id'], quotes: ['query_id', 'itinerary_id'], link_views: ['itinerary_id'], invoices: ['booking_id'], payment_links: ['token'], conversations: ['channel, address', 'status, waiting_since'], conversation_notes: ['conversation_id', 'chat_room_id'], chat_rooms: ['booking_id', 'status, waiting_since'], chat_members: ['room_id', 'kind, ref_id'], chat_messages: ['room_id'], mail_accounts: ['account_id'], web_visitors: ['token_hash', 'conversation_id'], sip_extensions: ['user_id'], ai_log: ['conversation_id, kind'], audit_log: ['entity, entity_id'], hotel_rates: ['hotel_id']
};
