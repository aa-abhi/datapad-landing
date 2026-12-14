/* Doc Check — default required-elements rule sheet (generic, editable in the UI).
   Each element is matched against the document text (case-insensitive).
   any:     keywords / regex sources — any one hit counts as present
   builtin: 'date' uses the date extractor instead of keywords
   visual:  true = normally a stamp/signature image, so a text miss is only a "check visually" note */
(function (root) {
  var DC = root.DC = root.DC || {};
  DC.DEFAULT_RULES = {
    version: 1,
    types: [
      { id: 'generic', name: 'Any document', detect: [],
        elements: [
          { id: 'date', label: 'A date', builtin: 'date' },
          { id: 'issuer', label: 'Issuer name or contact (phone, email, address)', any: ['phone', 'tel', 'mobile', 'email', '@', 'address', 'pin ', 'www.', 'http'] },
          { id: 'sign', label: 'Signature, seal or stamp mention', any: ['signature', 'signatory', 'signed', 'seal', 'stamp', 'authorised', 'authorized'], visual: true }
        ] },
      { id: 'invoice', name: 'Invoice / bill', detect: ['invoice', 'tax invoice', 'bill to', 'bill no', 'gstin', 'amount due', 'qty', 'hsn'],
        elements: [
          { id: 'inv_no', label: 'Invoice / bill number', any: ['invoice no', 'invoice number', 'invoice #', 'inv no', 'inv #', 'bill no', 'bill number', 'bill #'] },
          { id: 'inv_date', label: 'Invoice date', builtin: 'date' },
          { id: 'seller_id', label: 'Seller tax / registration ID', any: ['gstin', 'gst no', 'gst number', 'vat', 'tax id', 'pan', 'registration', 'trn', 'ein', 'cin'] },
          { id: 'buyer', label: 'Buyer / bill-to details', any: ['bill to', 'billed to', 'buyer', 'customer', 'ship to', 'sold to', 'patient', 'client'] },
          { id: 'items', label: 'Itemised lines (description, quantity or rate)', any: ['description', 'particulars', 'item', 'qty', 'quantity', 'rate', 'unit price'] },
          { id: 'total', label: 'Total amount', any: ['total', 'amount due', 'net payable', 'balance due'] },
          { id: 'tax', label: 'Tax breakup', any: ['gst', 'cgst', 'sgst', 'igst', 'vat', 'tax'] },
          { id: 'sign', label: 'Signature or stamp mention', any: ['signature', 'signatory', 'authorised', 'authorized', 'seal', 'stamp'], visual: true }
        ] },
      { id: 'receipt', name: 'Receipt / payment proof', detect: ['receipt', 'received with thanks', 'received from', 'payment received', 'transaction id', 'utr', 'paid'],
        elements: [
          { id: 'rcpt_no', label: 'Receipt / reference number', any: ['receipt no', 'receipt number', 'receipt #', 'reference', 'ref no', 'transaction id', 'txn id', 'utr', 'rrn'] },
          { id: 'rcpt_date', label: 'Date', builtin: 'date' },
          { id: 'payer', label: 'Payer / received-from name', any: ['received from', 'paid by', 'name', 'payer', 'customer'] },
          { id: 'amount', label: 'Amount', any: ['amount', 'total', 'paid', 'received', 'rs', 'inr', '₹', '$'] },
          { id: 'mode', label: 'Payment mode', any: ['cash', 'upi', 'card', 'cheque', 'check', 'neft', 'imps', 'rtgs', 'net banking', 'wallet', 'mode'] },
          { id: 'sign', label: 'Signature or stamp mention', any: ['signature', 'signatory', 'authorised', 'authorized', 'seal', 'stamp'], visual: true }
        ] },
      { id: 'bank_statement', name: 'Bank statement', detect: ['statement of account', 'account statement', 'opening balance', 'closing balance', 'narration', 'withdrawal', 'ifsc'],
        elements: [
          { id: 'acct', label: 'Account number', any: ['account no', 'account number', 'a/c', 'acct'] },
          { id: 'bank', label: 'Bank / branch identifier (IFSC, SWIFT, branch)', any: ['ifsc', 'swift', 'branch', 'bank'] },
          { id: 'holder', label: 'Account holder name', any: ['account holder', 'customer name', 'name', 'account name'] },
          { id: 'period', label: 'Statement period', any: ['period', 'statement from', 'from', 'statement date'] },
          { id: 'balance', label: 'Opening or closing balance', any: ['opening balance', 'closing balance', 'balance'] },
          { id: 'txn', label: 'Transaction columns (debit / credit)', any: ['debit', 'credit', 'withdrawal', 'deposit', 'dr', 'cr'] }
        ] },
      { id: 'medical', name: 'Medical record / prescription', detect: ['patient', 'diagnosis', 'discharge', 'prescription', 'rx', 'hospital', 'clinic', 'doctor', 'dr.'],
        elements: [
          { id: 'patient', label: 'Patient name', any: ['patient', 'name'] },
          { id: 'facility', label: 'Hospital / clinic name', any: ['hospital', 'clinic', 'diagnostic', 'laborator', 'medical centre', 'medical center', 'nursing home'] },
          { id: 'doctor', label: 'Doctor / practitioner name', any: ['dr.', 'dr ', 'doctor', 'consultant', 'physician', 'surgeon'] },
          { id: 'reg', label: 'Doctor / facility registration number', any: ['reg. no', 'reg no', 'registration', 'license', 'licence', 'regn'] },
          { id: 'clinical', label: 'Diagnosis, findings or advice', any: ['diagnosis', 'impression', 'findings', 'complaint', 'advice', 'treatment', 'medicine', 'rx'] },
          { id: 'med_date', label: 'Date', builtin: 'date' },
          { id: 'sign', label: 'Doctor signature or stamp mention', any: ['signature', 'signed', 'seal', 'stamp'], visual: true }
        ] },
      { id: 'certificate', name: 'Certificate / letter', detect: ['certificate', 'certify', 'certified', 'to whom it may concern', 'hereby'],
        elements: [
          { id: 'holder', label: 'Name of the person or entity', any: ['name', 'certify that', 'awarded to', 'issued to', 'mr.', 'mrs.', 'ms.'] },
          { id: 'authority', label: 'Issuing authority', any: ['issued by', 'authority', 'university', 'board', 'department', 'ministry', 'council', 'institute', 'company', 'limited', 'ltd'] },
          { id: 'cert_no', label: 'Certificate / reference number', any: ['certificate no', 'cert no', 'ref no', 'reference', 'serial', 'registration no', 'no.'] },
          { id: 'cert_date', label: 'Date of issue', builtin: 'date' },
          { id: 'sign', label: 'Signature, seal or stamp mention', any: ['signature', 'signatory', 'signed', 'seal', 'stamp', 'authorised', 'authorized'], visual: true }
        ] }
    ]
  };
})(typeof window !== 'undefined' ? window : globalThis);
