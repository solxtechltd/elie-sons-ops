/* Shared client helpers for the ERP and the mobile app: API client, formatting (Mauritius time), escaping, i18n. */
(function (g) {
  'use strict';
  const TZ = 4 * 3600e3;
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const ymd = ms => new Date(ms + TZ).toISOString().slice(0, 10);
  const hm = ms => ms == null ? '—' : new Date(ms + TZ).toISOString().slice(11, 16);
  const localIso = ms => new Date(ms + TZ).toISOString().slice(0, 16);
  const fromLocal = s => Date.parse(s + ':00Z') - TZ;
  const MON = { en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], fr: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'] };
  let lang = 'en'; try { lang = localStorage.getItem('es-lang') || (navigator.language || '').slice(0, 2) === 'fr' && 'fr' || 'en'; } catch (e) { }
  const fd = ms => { if (ms == null || ms === '') return '—'; if (typeof ms === 'string') ms = Date.parse(ms + 'T00:00:00Z') - TZ; const d = new Date(ms + TZ); return d.getUTCDate() + ' ' + MON[lang][d.getUTCMonth()] + ' ' + d.getUTCFullYear(); };
  const fdt = ms => ms == null ? '—' : fd(ms) + ' ' + hm(ms);
  // a time window: the end shows its own date whenever it falls on another day than the start ("30 Nov 2026 22:10–1 Dec 2026 00:40")
  const span = (a, b) => a == null ? '—' : fdt(a) + '–' + (b == null ? '…' : fd(a) === fd(b) ? hm(b) : fdt(b));
  const dur = min => { min = Math.round(min || 0); return Math.floor(min / 60) + 'h' + pad(min % 60); };
  const rs = v => v == null ? '—' : 'Rs ' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const rs0 = v => v == null ? '—' : 'Rs ' + Math.round(v).toLocaleString('en-US');
  const n1 = v => v == null ? '—' : (Math.round(v * 10) / 10).toLocaleString('en-US');
  const ago = ms => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? T('just now') : m < 60 ? m + ' min' : m < 1440 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' d'; };
  const FR = {
    'Dashboard': 'Tableau de bord', 'All modules': 'Tous les modules', 'Funeral Operations': 'Opérations funéraires', 'Resource Planning': 'Planification des ressources', 'Fleet Management': 'Gestion de flotte', 'Staff & Attendance': 'Personnel et présences', 'Costing & Finance': 'Coûts et finances', 'Reports': 'Rapports', 'Settings': 'Paramètres',
    'Dispatch board': 'Tableau de répartition', 'Funeral cases': 'Dossiers funéraires', 'Create funeral operation': 'Créer une opération funéraire', 'Vehicle runs': 'Trajets véhicules', 'Mobile sync exceptions': 'Exceptions de synchronisation', 'Resource calendar': 'Calendrier des ressources', 'Vehicles': 'Véhicules', 'Compliance': 'Conformité', 'Maintenance': 'Entretien', 'Fuel & electricity': 'Carburant et électricité', 'Odometer review': 'Contrôle des compteurs', 'Incidents': 'Incidents', 'Live tracking': 'Suivi en direct', 'Employees': 'Employés', 'Timesheets': 'Feuilles de temps', 'Schedules': 'Horaires', 'Payroll exports': 'Exports de paie', 'Costs': 'Coûts', 'Monthly reconciliation': 'Rapprochement mensuel', 'Expenses': 'Dépenses', 'Exports & integrations': 'Exports et intégrations', 'Leasing & financing': 'Leasing et financement', 'Budgets': 'Budgets', 'Period close': 'Clôture de période', 'Users & devices': 'Utilisateurs et appareils', 'Pay rules & holidays': 'Règles de paie et jours fériés', 'Mandatory documents': 'Documents obligatoires', 'Templates': 'Modèles', 'Locations': 'Lieux', 'Notification log': 'Journal des notifications', 'Audit trail': "Piste d'audit", 'System': 'Système',
    'Sign in': 'Se connecter', 'Sign out': 'Se déconnecter', 'Username': "Nom d'utilisateur", 'Password': 'Mot de passe', 'Authenticator code': "Code d'authentification", 'Search': 'Rechercher', 'Save': 'Enregistrer', 'Cancel': 'Annuler', 'Close': 'Fermer', 'Confirm': 'Confirmer', 'Approve': 'Approuver', 'Reject': 'Rejeter', 'Return': 'Retourner', 'Back': 'Retour', 'Next': 'Suivant', 'Continue': 'Continuer', 'Refresh': 'Actualiser', 'Download CSV': 'Télécharger CSV', 'Print': 'Imprimer', 'Reason': 'Motif', 'Status': 'Statut', 'Vehicle': 'Véhicule', 'Driver': 'Chauffeur', 'Employee': 'Employé', 'Date': 'Date', 'From': 'De', 'To': 'À', 'Amount': 'Montant', 'Total': 'Total', 'Details': 'Détails', 'Actions': 'Actions', 'None': 'Aucun', 'Yes': 'Oui', 'No': 'Non', 'Upload': 'Téléverser', 'Run': 'Trajet', 'Mission': 'Mission', 'Case': 'Dossier', 'Planned': 'Prévu', 'Actual': 'Réel', 'Distance': 'Distance', 'Branch': 'Succursale', 'Entity': 'Entité', 'Notes': 'Notes', 'Online': 'En ligne', 'Offline': 'Hors ligne',
    'Draft': 'Brouillon', 'Assigned': 'Assigné', 'Awaiting Acknowledgement': 'En attente de confirmation', 'Confirmed': 'Confirmé', 'Dispatched': 'Expédié', 'In Progress': 'En cours', 'Completed': 'Terminé', 'Suspended': 'Suspendu', 'Approved': 'Approuvé', 'Closed': 'Clôturé', 'Cancelled': 'Annulé', 'Pending Approval': 'En attente d\'approbation', 'Submitted': 'Soumis', 'Supervisor approved': 'Approuvé superviseur', 'HR approved': 'Approuvé RH', 'Exported': 'Exporté', 'Valid': 'Valide', 'Expired': 'Expiré', 'Missing': 'Manquant', 'Unverified': 'Non vérifié', 'Due': 'Échu', 'Due soon': 'Bientôt dû',
    'Budgeted': 'Budgété', 'Committed': 'Engagé', 'Provisional actual': 'Réel provisoire', 'Approved actual': 'Réel approuvé', 'Final': 'Définitif',
    'Satisfactory': 'Satisfaisant', 'Defect identified': 'Défaut constaté', 'Critical defect': 'Défaut critique',
    'Home': 'Accueil', 'My runs': 'Mes trajets', 'Timesheet': 'Feuille de temps', 'More': 'Plus', 'Clock in': 'Pointer l\'arrivée', 'Clock out': 'Pointer le départ', 'Start break': 'Début de pause', 'End break': 'Fin de pause', 'Current assignment': 'Affectation en cours', 'Next assignment': 'Prochaine affectation', 'No assignment': 'Aucune affectation', 'Open in Google Maps': 'Ouvrir dans Google Maps', 'Report a problem': 'Signaler un problème', 'Emergency assistance': "Assistance d'urgence",
    'Acknowledge assignment': "Confirmer l'affectation", 'Confirm vehicle readiness': 'Confirmer que le véhicule est prêt', 'Enter starting odometer': 'Saisir le compteur de départ', 'Start vehicle run': 'Démarrer le trajet', 'Confirm arrival': "Confirmer l'arrivée", 'Verify collection': 'Vérifier la prise en charge', 'Verify handover': 'Vérifier la remise', 'Depart': 'Départ', 'Enter ending odometer': "Saisir le compteur d'arrivée", 'Complete vehicle run': 'Terminer le trajet', 'Join run': 'Rejoindre le trajet', 'Leave run': 'Quitter le trajet',
    'Pending': 'En attente', 'Synchronised': 'Synchronisé', 'Rejected': 'Rejeté', 'Retry': 'Nouvel essai', 'Sync queue': "File d'attente", 'Tracking active': 'Suivi actif', 'Tracking off': 'Suivi désactivé', 'just now': "à l'instant", 'Scan code': 'Scanner le code', 'Notifications': 'Notifications', 'Profile': 'Profil', 'Expense': 'Dépense', 'Fuel': 'Carburant', 'Charging': 'Recharge', 'Language': 'Langue', 'Biometric unlock': 'Déverrouillage biométrique', 'Enable notifications': 'Activer les notifications'
  };
  // labels added in version 7.4 (QA pass of 30 Nov – 1 Dec 2026)
  Object.assign(FR, {
    'QC check-in': 'Contrôle QC à l’entrée', 'Approve preparation checklist': 'Approuver la liste de préparation', 'Complete QC checklist': 'Terminer la liste de contrôle QC', 'Move in cold room': 'Déplacer en chambre froide', 'Place in cold room': 'Mettre en chambre froide',
    'Release to the family or funeral home': 'Remettre à la famille ou au funérarium', 'Release to transfer team': 'Remettre à l’équipe de transfert', 'not recorded': 'non enregistré', 'not applicable to this service': 'sans objet pour ce service',
    'battery': 'batterie', 'ago': 'auparavant', 'Driver reading at readiness check': 'Relevé du chauffeur au contrôle de départ', 'Charging session': 'Session de recharge', 'Staff reading': 'Relevé du personnel', 'running late': 'en retard', 'expected end': 'fin prévue',
    'Contract': 'Contrat', 'Service': 'Service', 'Identity verified': 'Identité vérifiée', 'Checklist': 'Liste de contrôle', 'Open items': 'Points ouverts', 'Embalmer': 'Thanatopracteur', 'Embalming to be done': 'Thanatopraxie à faire', 'Cold room place': 'Emplacement en chambre froide',
    'Released to': 'Remis à', 'Role': 'Rôle', 'Scope': 'Périmètre', 'Active': 'Actif', 'Password': 'Mot de passe', 'Authenticator': 'Authentificateur', 'Funeral': 'Funérailles', 'Collection': 'Levée du corps', 'Deceased': 'Défunt', 'Entity': 'Entité', 'Planned start': 'Début prévu', 'Planned end': 'Fin prévue',
    'Size': 'Taille', 'Note': 'Note', 'Km': 'Km', 'none': 'aucun', 'none (non-contractual)': 'aucun (hors contrat)', 'yes': 'oui', 'no': 'non', 'ticked': 'cochés', 'Before': 'Avant', 'After': 'Après',
    'Reference': 'Référence', 'State': 'État', 'Actual start': 'Début réel', 'Actual end': 'Fin réelle', 'Registration': 'Immatriculation', 'Reasons': 'Motifs', 'Type': 'Type', 'Expiry date': 'Date d’expiration', 'Item': 'Élément', 'Due at': 'Échéance à', 'Due date': 'Date d’échéance',
    'Km left': 'Km restants', 'Days left': 'Jours restants', 'Odometer': 'Compteur', 'Odometer basis': 'Base du compteur', 'estimated': 'estimé', 'verified': 'vérifié', 'Distance': 'Distance', 'Complete': 'Complet', 'Missing': 'Manquant', 'Category': 'Catégorie', 'Supplier': 'Fournisseur',
    'Affected booking': 'Réservation affectée', 'Resource': 'Ressource', 'Delayed run': 'Trajet retardé', 'Overlap': 'Chevauchement', 'Code': 'Code', 'Error': 'Erreur', 'Severity': 'Gravité', 'Reported': 'Signalé', 'Flags': 'Alertes', 'Time': 'Heure', 'No records.': 'Aucun enregistrement.', 'day': 'jour', 'days': 'jours',
    'Enter the name of the deceased.': 'Saisissez le nom du défunt.', 'Departure from base for the collection': 'Départ de la base pour la levée du corps', 'The collection vehicle leaves the base (Pointe aux Sables) at this time; its preparation is before. Blank = as soon as possible (next 15-minute slot after 45 min).': 'Le véhicule de levée quitte la base (Pointe aux Sables) à cette heure ; sa préparation a lieu avant. Vide = dès que possible (créneau de 15 minutes suivant, après 45 min).', 'Choose the service type.': 'Choisissez le type de service.', 'The date of death cannot be in the future.': 'La date du décès ne peut pas être dans le futur.', 'Correct the highlighted fields to continue.': 'Corrigez les champs signalés pour continuer.'
  });
  // place of death picker (every hospital, clinic and home of rest in Mauritius)
  Object.assign(FR, { 'Hospital': 'Hôpital', 'Private clinic': 'Clinique privée', 'Home of rest': 'Maison de retraite', 'Nursing home': 'Maison de soins', 'Other': 'Autre', 'Type a name or a town to search': 'Tapez un nom ou une ville pour chercher',
    'Choose from the matches': 'Choisissez parmi les résultats', 'No match — leave it empty and write it under details': 'Aucun résultat — laissez vide et précisez dans les détails', 'Hospital, clinic or home of rest': 'Hôpital, clinique ou maison de retraite' });
  function T(k) { return lang === 'fr' && FR[k] || k; }
  function setLang(l) { lang = l === 'fr' ? 'fr' : 'en'; try { localStorage.setItem('es-lang', lang); } catch (e) { } document.documentElement.lang = lang; }
  /* API client */
  const store = { get: k => { try { return sessionStorage.getItem(k) || localStorage.getItem(k); } catch (e) { return null; } } };
  function makeApi(getToken, onAuthFail) {
    return async function api(method, path, body) {
      const opt = { method, headers: { 'Content-Type': 'application/json' } }; const t = getToken(); if (t) opt.headers.Authorization = 'Bearer ' + t;
      if (body !== undefined) opt.body = JSON.stringify(body);
      let res; try { res = await fetch(path, opt); } catch (e) { const err = new Error('Network unavailable'); err.code = 'NETWORK'; err.network = true; throw err; }
      if (res.headers.get('content-type') && res.headers.get('content-type').includes('text/csv')) return { blob: await res.blob(), name: (res.headers.get('content-disposition') || '').replace(/.*filename="([^"]+)".*/, '$1') };
      if (res.headers.get('content-type') && !res.headers.get('content-type').includes('json')) return { blob: await res.blob() };
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { const err = new Error(j.error || ('HTTP ' + res.status)); err.code = j.code; err.status = res.status; err.details = j.details; if (res.status === 401 && onAuthFail) onAuthFail(err); throw err; }
      return j;
    };
  }
  function fileToB64(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file); }); }
  async function upload(api, file, purpose) { if (!file) return null; const mime = /\.glb$/i.test(file.name) ? 'model/gltf-binary' : file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : 'image/jpeg'); const data = await fileToB64(file); return (await api('POST', '/api/files', { name: file.name, mime, data, purpose })).id; }
  /* History / audit values in words: field labels, yes/no, dates, "none" — never null, undefined or JSON on screen. */
  const CH_LABEL = { contract: 'Contract', contract_no: 'Contract', service: 'Service', service_type: 'Service', idVerified: 'Identity verified', checklist: 'Checklist', missing: 'Open items', embalmer: 'Embalmer', embalming: 'Embalming to be done',
    place: 'Cold room place', to: 'Released to', run: 'Run', status: 'Status', reason: 'Reason', role: 'Role', scope: 'Scope', active: 'Active', password: 'Password', mfa: 'Authenticator', funeral_at: 'Funeral', collect_at: 'Collection',
    deceased: 'Deceased', branch_id: 'Branch', entity_id: 'Entity', vehicle_id: 'Vehicle', emp_id: 'Employee', planned_start: 'Planned start', planned_end: 'Planned end', size: 'Size', note: 'Note', km: 'Km', amount: 'Amount', gross: 'Amount' };
  const CH_NONE = { contract: 'none (non-contractual)', contract_no: 'none (non-contractual)' };
  const chLabel = k => T(CH_LABEL[k] || String(k).replace(/_id$/, '').replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase()));
  function chValue(k, x) {
    if (x == null || x === '') return esc(T(CH_NONE[k] || 'none'));
    if (typeof x === 'boolean') return esc(T(x ? 'yes' : 'no'));
    if (typeof x === 'number' && /^(cost|total|amount|gross|net|vat|budget|price|fee)$/i.test(k)) return esc(rs(x));
    if (typeof x === 'number') return x > 946684800000 && x < 4102444800000 ? fdt(x) : esc(x.toLocaleString('en-GB'));
    if (typeof x === 'string') return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(x) ? fdt(fromLocal(x.slice(0, 16))) : esc(x.length > 160 ? x.slice(0, 157) + '…' : x);
    if (Array.isArray(x)) return x.length ? x.map(v => chValue(k, v)).join('; ') : esc(T('none'));
    const vals = Object.values(x);
    if (vals.length && vals.every(v => typeof v === 'boolean')) // a checklist: ticked and open items as a short list
      return `${vals.filter(Boolean).length}/${vals.length} ${esc(T('ticked'))}<ul class="chl">${Object.entries(x).map(([i, ok]) => `<li class="${ok ? 'ok' : 'no'}">${ok ? '✓' : '✗'} ${esc(i)}</li>`).join('')}</ul>`;
    return Object.entries(x).filter(([, v]) => v !== undefined).map(([kk, v]) => esc(chLabel(kk)) + ': ' + chValue(kk, v)).join('; ');
  }
  function changeText(json) {
    let v; try { v = JSON.parse(json); } catch (e) { return esc(json); }
    if (v && typeof v === 'object' && !Array.isArray(v)) return Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => esc(chLabel(k)) + ': ' + chValue(k, x)).join(', ');
    return chValue('', v);
  }
  g.ES = { esc, ymd, hm, localIso, fromLocal, fd, fdt, span, changeText, dur, rs, rs0, n1, ago, T, setLang, get lang() { return lang; }, makeApi, upload, fileToB64 };
})(window);
