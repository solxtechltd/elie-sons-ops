'use strict';
/* Shared reference lists of the operations modules: the service list of the fiche technique (from ERP 001 and the
   Elie & Sons price list headings), the store items they draw on, and the bookable facilities (chapels, choir, priests,
   cold-room racks). Prices are NOT kept here: this repository is public and the price list is an internal document.
   Prices are entered in Settings → Price list (or imported from a CSV) and stored in the database.
   Ids are stable: the fiche, the store and billing all refer to them. */

// I(id, english, french, options) — options: qty (quantity asked), unit, store (store item drawn), facility (booked in the planner)
const I = (id, en, fr, o) => Object.assign({ id, en, fr }, o || {});
const Q = (unit, def) => ({ qty: true, unit: unit || 'unit', def: def || 1 });

const CATALOGUE = [
  { key: 'care', en: 'Care & Preparation', fr: 'Soins et préparation', sections: [
    { id: 'care-formal', en: 'Formalities & mortuary stay', fr: 'Formalités et séjour mortuaire', items: [
      I('adm_pw', 'Administrative formalities — Plaines Wilhems (civil status, radio notice, sanitary)', 'Démarches administratives — Plaines Wilhems'),
      I('adm_out', 'Administrative formalities — outside Plaines Wilhems', 'Démarches administratives — hors Plaines Wilhems'),
      I('morgue_n1', 'Morgue, per night (nights 1 to 5)', 'Morgue, par nuit (5 premières nuits)', Q('night')),
      I('morgue_n6', 'Morgue, per night (from night 6)', 'Morgue, par nuit (à partir de la 6e)', Q('night'))] },
    { id: 'care-transfer', en: 'Transfer of the deceased', fr: 'Transfert du défunt', one: true, items: [
      I('tr_pw', 'Transfer to the place of the wake — within Plaines Wilhems', 'Transfert jusqu’au lieu de la veillée — Plaines Wilhems'),
      I('tr_out', 'Transfer to the place of the wake — outside Plaines Wilhems', 'Transfert jusqu’au lieu de la veillée — hors Plaines Wilhems')] },
    { id: 'care-bag', en: 'Body bag & isolation', fr: 'Sac mortuaire et isolation', items: [
      I('bag_s', 'Body bag, small', 'Sac mortuaire, petit', { store: 'BAG-S' }), I('bag_l', 'Body bag, large', 'Sac mortuaire, grand', { store: 'BAG-L' }),
      I('flexoseal', 'Flexoseal (isolation of the body)', 'Flexoseal (isolation du corps)', { store: 'FLEXO' })] },
    { id: 'care-emb', en: 'Embalming', fr: 'Thanatopraxie', items: [
      I('emb_art', 'Arterial embalming', 'Soins de conservation artériels', { store: 'EMB-KIT' }), I('emb_cav', 'Cavity embalming', 'Soins de conservation cavitaires', { store: 'EMB-KIT' }),
      I('asp', 'Emergency aspiration', 'Aspiration d’urgence')] },
    { id: 'care-pres', en: 'Presentation of the deceased', fr: 'Présentation du défunt', items: [
      I('bath', 'Bathing and dressing (clothes supplied by the family)', 'Bain et habillement mortuaire'), I('shave', 'Shaving', 'Rasage'), I('nails', 'Nail care', 'Soin des ongles'),
      I('dent', 'Dentures fitted', 'Pose de la prothèse dentaire')] },
    { id: 'care-mk', en: 'Make-up', fr: 'Maquillage', one: true, items: [I('mk_none', 'No make-up', 'Sans maquillage'), I('mk_light', 'Light', 'Léger'), I('mk_nat', 'Natural', 'Naturel'), I('mk_full', 'Full', 'Complet')] },
    { id: 'care-hair', en: 'Hair', fr: 'Coiffure', one: true, items: [I('h_norm', 'Normal', 'Normale'), I('h_fix', 'Fixed', 'Fixée'), I('h_loose', 'Left loose', 'Cheveux détachés'), I('h_braid', 'Braid', 'Tresse'), I('h_bun', 'Bun', 'Chignon'), I('h_shave', 'Shaved', 'Rasée')] }
  ] },
  { key: 'coffin', en: 'Coffins & Funeral Articles', fr: 'Cercueils et articles funéraires', sections: [
    { id: 'coffin-main', en: 'Coffin or urn', fr: 'Cercueil ou urne', one: true, required: true, items: [
      I('c_loc_pine', 'Coffin, local — pine', 'Cercueil local — pin', { store: 'CF-LOC-PINE' }), I('c_loc_pine_pl', 'Coffin, local — pine, lead-lined', 'Cercueil local — pin plombé', { store: 'CF-LOC-PINE-PL' }),
      I('c_loc_teak', 'Coffin, local — teak', 'Cercueil local — teck', { store: 'CF-LOC-TEAK' }), I('c_loc_teak_pl', 'Coffin, local — teak, lead-lined', 'Cercueil local — teck plombé', { store: 'CF-LOC-TEAK-PL' }),
      I('c_sa_plat', 'Coffin, South Africa — flat lid', 'Cercueil Afrique du Sud — plat', { store: 'CF-SA-PLAT' }), I('c_sa_combe', 'Coffin, South Africa — comb lid', 'Cercueil Afrique du Sud — combé', { store: 'CF-SA-COMBE' }),
      I('c_sa_pine', 'Coffin, South Africa — pine', 'Cercueil Afrique du Sud — pin', { store: 'CF-SA-PINE' }), I('c_sa_pine_pl', 'Coffin, South Africa — pine, lead-lined', 'Cercueil Afrique du Sud — pin plombé', { store: 'CF-SA-PINE-PL' }),
      I('c_sa_teak', 'Coffin, South Africa — teak', 'Cercueil Afrique du Sud — teck', { store: 'CF-SA-TEAK' }), I('c_sa_teak_pl', 'Coffin, South Africa — teak, lead-lined', 'Cercueil Afrique du Sud — teck plombé', { store: 'CF-SA-TEAK-PL' }),
      I('u_ceramic', 'Urn, ceramic', 'Urne en céramique', { store: 'URN-CER' }), I('u_wood_s', 'Urn, wood — small', 'Urne en bois — petite', { store: 'URN-WOOD-S' }), I('u_wood_l', 'Urn, wood — large', 'Urne en bois — grande', { store: 'URN-WOOD-L' }),
      I('u_mango_s', 'Urn, mango wood 6×4×6 in', 'Urne en bois de manguier 6×4×6', { store: 'URN-MANGO-S' }), I('u_mango_l', 'Urn, mango wood 7×9 in', 'Urne en bois de manguier 7×9', { store: 'URN-MANGO-L' }),
      I('u_pla', 'Urn, plant-based PLA+ 3.5 L', 'Urne écologique PLA+ 3,5 L', { store: 'URN-PLA' })] },
    { id: 'coffin-art', en: 'Funeral articles', fr: 'Articles funéraires', items: [
      I('cross', 'Wooden cross', 'Croix en bois', Object.assign({ store: 'CROSS' }, Q())), I('portrait', 'Portrait photo A4 with frame', 'Portrait photo A4 et cadre', { store: 'FRAME-A4' }),
      I('condol', 'Book of condolences', 'Livre de condoléances', { store: 'CONDOL' })] }
  ] },
  { key: 'ceremony', en: 'Ceremony & Tributes', fr: 'Cérémonie et hommages', sections: [
    { id: 'cer-chapel', en: 'Chapelle ardente (8 am to 11 pm)', fr: 'Chapelle ardente (8h à 23h)', one: true, items: [
      I('ch_marguerite', 'Chapel Marguerite', 'Chapelle Marguerite', { facility: 'CH-MARG' }), I('ch_lys', 'Chapel Lys', 'Chapelle Lys', { facility: 'CH-LYS' }), I('ch_rose', 'Chapel Rose', 'Chapelle Rose', { facility: 'CH-ROSE' }),
      I('ch_orchidee', 'Chapel Orchidée', 'Chapelle Orchidée', { facility: 'CH-ORCH' }), I('ch_lotus', 'Chapel Lotus', 'Chapelle Lotus', { facility: 'CH-LOTUS' })] },
    { id: 'cer-view', en: 'Viewing & reception', fr: 'Recueillement et accueil', items: [
      I('orn', 'Mortuary ornaments and candles', 'Ornements mortuaires et bougies', { store: 'CANDLES' }), I('canape', 'Canapé (viewing stand)', 'Canapé', { store: 'CANAPE' }),
      I('chairs', 'Chairs', 'Chaises', Object.assign({ store: 'CHAIR' }, Q('chair', 20))), I('chairs_cov', 'Chairs with cover', 'Chaises avec couverture', Object.assign({ store: 'CHAIR-COV' }, Q('chair', 20))),
      I('coffee_chapel', 'Coffee service with barman, 100 coffees — chapel, 7 pm to 10 pm', 'Service café avec barman, 100 cafés — chapelle'), I('coffee_ext', 'Coffee service with barman, 100 coffees — outside, 2 hours', 'Service café avec barman, 100 cafés — externe')] },
    { id: 'cer-trib', en: 'Tributes & notices', fr: 'Hommages et annonces', items: [
      I('flowers', 'Flowers from Jackie’s Floral (ordered from the flower shop)', 'Fleurs Jackie’s Floral'), I('ladies', 'White Ladies', 'Dames en blanc'),
      I('notice', 'Radio and newspaper notices', 'Avis radio et journaux')] },
    { id: 'cer-rel', en: 'Religious service & music', fr: 'Office religieux et musique', items: [
      I('choir', 'Choir: sound, a soloist and a musician, 45 minutes', 'Chorale : sonorisation, soliste et musicien, 45 min', { facility: 'CHOIR' }),
      I('singer', 'Singer', 'Chanteur', { facility: 'SINGER' }), I('priest', 'Priest', 'Prêtre', { facility: 'PRIEST' }), I('pandit', 'Pandit', 'Pandit', { facility: 'PANDIT' })] }
  ] },
  { key: 'transport', en: 'Transport & Procession', fr: 'Transport et convoi funéraire', sections: [
    { id: 'tr-dec', en: 'The deceased', fr: 'Le défunt', items: [I('hearse', 'Hearse or limousine', 'Corbillard ou limousine'), I('bearers', 'Pallbearers', 'Porteurs')] },
    { id: 'tr-palq', en: 'Palanquin', fr: 'Palanquin', one: true, items: [I('palq', 'Palanquin', 'Palanquin', { store: 'PALANQUIN' }), I('palqf', 'Palanquin with flowers', 'Palanquin fleuri', { store: 'PALANQUIN' })] },
    { id: 'tr-fam', en: 'The family', fr: 'La famille', items: [I('car', 'Family car', 'Voiture de deuil', Q('car')), I('bus', 'Coach, 29 seats', 'Autocar, 29 places', Q('coach'))] }
  ] },
  { key: 'final', en: 'Final Resting Arrangements', fr: 'Inhumation ou crémation', sections: [
    { id: 'fin-type', en: 'Type of funeral', fr: 'Type d’obsèques', one: true, required: true, items: [I('burial', 'Burial', 'Inhumation'), I('cremation', 'Cremation', 'Crémation')] },
    { id: 'fin-site', en: 'Cemetery or crematorium', fr: 'Cimetière ou crématorium', items: [
      I('cem_fees', 'Cemetery or crematorium fees', 'Frais de cimetière ou de crématorium'), I('ashes', 'Collection of ashes', 'Récupération des cendres'), I('ashes_cer', 'Ashes ceremony', 'Cérémonie des cendres'),
      I('tomb', 'Tombstone work (Tombscare)', 'Travaux de pierre tombale (Tombscare)')] },
    { id: 'fin-eq', en: 'Equipment at the site', fr: 'Matériel sur place', items: [
      I('marquee', 'Marquee 3 × 3 m', 'Marquise 3 × 3 m', Object.assign({ store: 'MARQ-3X3' }, Q('marquee'))), I('canopy', 'Canopy', 'Dais', { store: 'CANOPY' }), I('tent', 'Tent', 'Tente', Object.assign({ store: 'TENT' }, Q('tent'))),
      I('lower', 'Coffin lowering device', 'Descendeur de cercueil', { store: 'LOWER' }), I('jupon', 'Table skirting (jupon)', 'Jupon de table', { store: 'JUPON' }), I('bin', 'Bin', 'Poubelle', { store: 'BIN' }),
      I('delivery', 'Delivery fees', 'Frais de livraison')] }
  ] }
];

/* Items held in the store. kind: coffin (tracked one by one, by serial number), urn, consumable, rental (issued and returned). */
const S = (id, name, kind, unit, o) => Object.assign({ id, name, kind, unit: unit || 'unit' }, o || {});
const STORE_ITEMS = [
  S('CF-LOC-PINE', 'Coffin, local — pine', 'coffin'), S('CF-LOC-PINE-PL', 'Coffin, local — pine, lead-lined', 'coffin'), S('CF-LOC-TEAK', 'Coffin, local — teak', 'coffin'), S('CF-LOC-TEAK-PL', 'Coffin, local — teak, lead-lined', 'coffin'),
  S('CF-SA-PLAT', 'Coffin, South Africa — flat lid', 'coffin'), S('CF-SA-COMBE', 'Coffin, South Africa — comb lid', 'coffin'), S('CF-SA-PINE', 'Coffin, South Africa — pine', 'coffin'),
  S('CF-SA-PINE-PL', 'Coffin, South Africa — pine, lead-lined', 'coffin'), S('CF-SA-TEAK', 'Coffin, South Africa — teak', 'coffin'), S('CF-SA-TEAK-PL', 'Coffin, South Africa — teak, lead-lined', 'coffin'),
  S('URN-CER', 'Urn, ceramic', 'urn'), S('URN-WOOD-S', 'Urn, wood — small', 'urn'), S('URN-WOOD-L', 'Urn, wood — large', 'urn'), S('URN-MANGO-S', 'Urn, mango wood 6×4×6 in', 'urn'), S('URN-MANGO-L', 'Urn, mango wood 7×9 in', 'urn'), S('URN-PLA', 'Urn, PLA+ 3.5 L', 'urn'),
  S('BAG-S', 'Body bag, small', 'consumable'), S('BAG-L', 'Body bag, large', 'consumable'), S('FLEXO', 'Flexoseal', 'consumable'), S('EMB-KIT', 'Embalming kit', 'consumable'),
  S('CROSS', 'Wooden cross', 'consumable'), S('FRAME-A4', 'A4 portrait frame', 'consumable'), S('CONDOL', 'Book of condolences', 'consumable'), S('CANDLES', 'Candles and ornaments set', 'consumable'),
  S('CHAIR', 'Chair', 'rental', 'chair'), S('CHAIR-COV', 'Chair with cover', 'rental', 'chair'), S('MARQ-3X3', 'Marquee 3 × 3 m', 'rental'), S('CANOPY', 'Canopy', 'rental'), S('TENT', 'Tent', 'rental'),
  S('LOWER', 'Coffin lowering device', 'rental'), S('JUPON', 'Table skirting', 'rental'), S('BIN', 'Bin', 'rental'), S('CANAPE', 'Canapé (viewing stand)', 'rental'), S('PALANQUIN', 'Palanquin', 'rental'),
  S('FLOWER-STAND', 'Flower stand', 'rental')
];

/* Bookable facilities of the time planner. Chapels open 08:00 to 23:00 (price list). */
const F = (id, name, kind, o) => Object.assign({ id, name, kind }, o || {});
const FACILITIES = [
  F('CH-MARG', 'Chapel Marguerite', 'chapel', { open: '08:00', close: '23:00' }), F('CH-LYS', 'Chapel Lys', 'chapel', { open: '08:00', close: '23:00' }), F('CH-ROSE', 'Chapel Rose', 'chapel', { open: '08:00', close: '23:00' }),
  F('CH-ORCH', 'Chapel Orchidée', 'chapel', { open: '08:00', close: '23:00' }), F('CH-LOTUS', 'Chapel Lotus', 'chapel', { open: '08:00', close: '23:00' }),
  F('CHOIR', 'Choir', 'choir'), F('SINGER', 'Singer', 'singer'), F('PRIEST', 'Priest', 'priest'), F('PANDIT', 'Pandit', 'pandit')
].concat([1, 2, 3, 4, 5, 6, 7, 8].map(n => F('RACK-0' + n, 'Cold room bay ' + n, 'rack')));

const ALL_ITEMS = CATALOGUE.flatMap(c => c.sections.flatMap(s => s.items.map(i => Object.assign({ cat: c.key, section: s.id }, i))));
module.exports = { CATALOGUE, STORE_ITEMS, FACILITIES, ALL_ITEMS };
