// Persistence contract for Studio records. The corresponding backend must be
// provisioned before these operations can be used.
export function studioRecords(supabase, studioId) {
  const unwrap = async request => {
    const { data, error } = await request;
    if (error) throw new Error(error.message || 'Archivio non disponibile.');
    return data;
  };
  const list = (table, columns) => unwrap(supabase.from(table).select(columns).eq('studio_id', studioId));
  const call = (name, args) => unwrap(supabase.rpc(name, { p_studio_id: studioId, ...args }));
  return {
    async load() {
      const [accounts, payments, templates, consents] = await Promise.all([
        list('studio_billing_accounts', '*'),
        list('studio_payment_entries', '*'),
        list('studio_consent_templates', '*'),
        list('studio_consents', '*')
      ]);
      return { accounts: accounts || [], payments: payments || [], templates: templates || [], consents: consents || [] };
    },
    setTotal: (appointmentId, cents, operationId) => call('inkme_studio_set_payment_total', {
      p_appointment_id: appointmentId, p_total_cents: cents, p_operation_id: operationId
    }),
    recordPayment: (appointmentId, payment, operationId) => call('inkme_studio_record_payment', {
      p_appointment_id: appointmentId, p_amount_cents: payment.amount_cents,
      p_payment_date: payment.date, p_method: payment.method, p_operation_id: operationId
    }),
    reversePayment: (entryId, reason, operationId) => call('inkme_studio_reverse_payment', {
      p_entry_id: entryId, p_reason: reason, p_operation_id: operationId
    }),
    saveTemplate: (template, operationId) => call('inkme_studio_save_consent_template', {
      p_template: template, p_operation_id: operationId
    }),
    sign: (document, operationId) => call('inkme_studio_sign_consent', {
      p_document: document, p_operation_id: operationId
    })
  };
}
