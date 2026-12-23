// The platform's own tables: agencies, plans, invoices and the people who run the service.
// They live in their own file (platform.db), apart from every agency's data.
const t = (cols, opt = {}) => ({ cols, api: false, search: [], refs: {}, ...opt });
export const platformTables = {
  agencies: t('uid slug name country currency timezone contact_name email phone status plan_id:i cycle next_plan_id:i next_cycle trial_ends_at period_start period_end cancel_at_end:b coupon_id:i coupon_left:i custom_domain domain_token domain_ok:b home:b usage:j seen_at source notes reason read_only_at closed_at', { unique: ['uid', 'slug'], index: ['custom_domain', 'status'] }),
  plans: t('name description position:i prices:j limits:j features:j highlight:b public:b active:b'),
  subscriptions: t('ref token agency_id:i kind plan_id:i plan_name cycle period_from period_to amount:n discount:n tax_name tax_rate:n tax:n total:n currency status due_date paid_at method reference proof_at gateway gateway_id reminders:j notes', { unique: ['ref', 'token'], index: ['agency_id', 'status'] }),
  coupons: t('code description percent:n cycles:i max_uses:i used:i expires_at active:b', { unique: ['code'] }),
  platform_users: t('name email password_hash role active:b twofa_secret:e twofa_enabled:b must_change_password:b last_seen_at', { unique: ['email'] }),
  platform_sessions: t('token_hash user_id:i ip user_agent last_seen_at ended_at', { index: ['token_hash'] }),
  platform_log: t('agency_id:i actor kind summary', { index: ['agency_id'] }),
  platform_mail: t('to_address subject body status error agency_id:i'),
  signups: t('token email data:e code_hash attempts:i expires_at', { unique: ['token'] }),
  help_requests: t('ref agency_id:i topic subject status priority opened_by opened_email assigned_to:i last_at last_from', { index: ['agency_id', 'status'] }),
  help_messages: t('ticket_id:i side author body', { index: ['ticket_id'] }),
  announcements: t('title body kind plan_id:i from_date to_date active:b'),
  support_visits: t('token_hash agency_id:i user_id:i user_name expires_at used_at', { index: ['token_hash'] })
};
