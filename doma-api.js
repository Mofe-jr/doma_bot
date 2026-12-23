import 'dotenv/config';

// DOMA's Supabase project and its public anon key, the same values the
// website's config.js publishes. SUPABASE_URL / SUPABASE_ANON_KEY override them.
export const DOMA_SUPABASE_URL = 'https://woodsdwveicynllmxbnn.supabase.co';
export const DOMA_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Indvb2RzZHd2ZWljeW5sbG14Ym5uIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUxMzk5MDYsImV4cCI6MjA5MDcxNTkwNn0.PEfmjh_OXd82l0a6R3uP8Wx-loZISLHQ0SWbuZZvfMg';

function setting(name, fallback = '') {
  const value = String(process.env[name] || '').trim() || fallback;
  if (!value) throw new Error(`${name} is not configured.`);
  return value;
}

/**
 * Client for DOMA's whatsapp-listing-action Edge Function. The bot holds only
 * the public anon key plus WHATSAPP_INGEST_SECRET; every database write happens
 * inside the Edge Function with the service role.
 */
export class DomaListingsApi {
  constructor() {
    const url = setting('SUPABASE_URL', DOMA_SUPABASE_URL).replace(/\/+$/, '');
    this.endpoint = `${url}/functions/v1/whatsapp-listing-action`;
    this.anonKey = setting('SUPABASE_ANON_KEY', DOMA_SUPABASE_ANON_KEY);
    this.ingestSecret = setting('WHATSAPP_INGEST_SECRET');
  }

  async request(body) {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept-Encoding': 'gzip, deflate, br',
        apikey: this.anonKey,
        Authorization: `Bearer ${this.anonKey}`,
        'x-whatsapp-ingest-secret': this.ingestSecret,
      },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error || `DOMA listing API failed (${response.status}).`);
    return data;
  }

  ingest(listing) {
    return this.request({ action: 'ingest', ...listing });
  }

  // command: "rented" | "delete". senderPhone lets a direct message from the
  // agent's number find listings they posted under a private (@lid) ID.
  agentCommand({ senderJid, senderPhone = null, command }) {
    return this.request({ action: 'agent_command', sender_jid: senderJid, sender_phone: senderPhone, command });
  }

  // The agent's one link to every listing DOMA took from them: { catalog_token, catalog_url, listing_count }.
  agentCatalogLink({ senderJid, senderPhone = null }) {
    return this.request({ action: 'agent_catalog_link', sender_jid: senderJid, sender_phone: senderPhone });
  }

  // Active (approved) group JIDs.
  listTargetGroups() {
    return this.request({ action: 'collector_groups' });
  }

  // Groups the bot is in, so an admin can switch them on from admin.html.
  reportGroups(groups) {
    return this.request({ action: 'report_groups', groups });
  }

  // Stores media in the DOMA Supabase bucket when Cloudinary is not configured.
  uploadMedia({ path, contentType, base64 }) {
    return this.request({ action: 'media_upload', path, content_type: contentType, data_base64: base64 });
  }

  queueListing(job) {
    return this.request({ action: 'queue_enqueue', ...job });
  }

  claimListingJobs({ workerId, limit = 1, leaseSeconds = 900 } = {}) {
    return this.request({ action: 'queue_claim', worker_id: workerId, limit, lease_seconds: leaseSeconds });
  }

  finishListingJob({ jobId, lockToken, state, error = '', retryInSeconds = 60, result = {} } = {}) {
    return this.request({
      action: 'queue_finish',
      job_id: jobId,
      lock_token: lockToken,
      state,
      error,
      retry_in_seconds: retryInSeconds,
      result,
    });
  }

  authStateList({ sessionId, after = null }) {
    return this.request({ action: 'auth_state_list', session_id: sessionId, after });
  }

  authStateGet({ sessionId, keys }) {
    return this.request({ action: 'auth_state_get', session_id: sessionId, keys });
  }

  authStateSet({ sessionId, entries }) {
    return this.request({ action: 'auth_state_set', session_id: sessionId, entries });
  }

  authStateClear({ sessionId }) {
    return this.request({ action: 'auth_state_clear', session_id: sessionId });
  }
}
