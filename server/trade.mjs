// Métier d'un devis / d'une facture, deviné d'après ce qu'ils contiennent : le texte de CHAQUE ligne (« Pose serrure
// 5 points », « Mise aux normes tableau électrique »), pas la catégorie d'un article préenregistré, ni la fiche à
// laquelle le document est (ou non) rattaché — un technicien fait souvent ses devis et factures sans passer par la fiche.
//
// Principe : un vocabulaire du métier (racines de mots, qui tolèrent les fautes de frappe : « serrurre », « plombrie »),
// chaque mot pesant plus ou moins. Une ligne va au métier qui a le plus de poids ; une facture mêlant serrure et
// électricité répartit son montant entre les deux. Les lignes sans indice (« Main d'œuvre », « Déplacement ») suivent
// le métier du reste du document ; sans aucun indice, on se rabat sur le type de la fiche, puis « Autre ».

export const OTHER = 'Autre'

const strip = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/œ/g, 'oe')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

// [racine ou expression, poids]. Une racine commence un mot du texte (« serrur » → serrure, serrurier, serrurerie,
// serrurre) ; une expression se retrouve mot à mot, chaque mot pouvant être au pluriel (« point de fermeture » →
// « points de fermeture »). Poids 3+ : le nom du métier ou une pièce sans ambiguïté ; 2 : pièce ou geste très
// caractéristique ; 1 : indice faible (mots qui servent aussi à d'autres métiers).
const VOCABULARY = {
  Serrurerie: [
    // le métier, les pièces
    ['serrur', 3], ['cylindre', 3], ['barillet', 3], ['verrou', 3], ['verrouill', 3], ['blindage', 3], ['blindee', 3], ['blinde', 3],
    ['microbillage', 3], ['gache', 3], ['paumelle', 3], ['entrebailleur', 3], ['judas', 3], ['cadenas', 3], ['antivol', 3], ['multipoint', 3],
    ['coffre fort', 3], ['coffre', 1], ['rideau metallique', 3], ['pene', 2], ['pene dormant', 3], ['rosace', 2], ['protege cylindre', 3],
    ['plaque de blindage', 3], ['plaque de protection', 2], ['cornier', 2], ['corniere', 2], ['ferme porte', 3], ['groom', 2],
    ['canon', 2], ['cle', 2], ['clef', 2], ['becquille', 2], ['poignee de porte', 2], ['poignee', 1], ['charniere', 2], ['ferrure', 2],
    ['boite aux lettres', 2], ['boite a lettres', 2], ['portail', 2], ['portillon', 2], ['grille', 1], ['porte de garage', 3], ['volet roulant', 2],
    ['volet roulant electrique', 5], ['porte de garage electrique', 5], ['motorisation', 2], ['porte coupe feu', 2], ['porte palliere', 2],
    ['porte blindee', 3], ['porte d entree', 2], ['gache electrique', 4], ['serrure electrique', 5], ['controle d acces', 2], ['badge', 1],
    ['digicode', 2], ['vigik', 2], ['verrou electrique', 4], ['serrure connectee', 4], ['cle connectee', 3],
    // les situations d'appel
    ['porte claquee', 3], ['porte fermee', 3], ['porte bloquee', 3], ['porte coincee', 3], ['porte qui claque', 3], ['ouverture de porte', 3],
    ['ouverture porte', 3], ['ouverture de coffre', 3], ['ouverture de serrure', 3], ['ouverture fine', 3], ['ouverture sans casse', 3],
    ['deblocage de porte', 3], ['deblocage de serrure', 3], ['effraction', 3], ['tentative d effraction', 4], ['cambriolage', 3],
    ['cle cassee', 3], ['cle perdue', 3], ['cle bloquee', 3], ['cle a l interieur', 3], ['cles a l interieur', 3], ['cles oubliees', 3],
    ['reproduction de cle', 3], ['double de cle', 3], ['duplicata de cle', 3], ['reglage de porte', 2], ['reglage porte', 2],
    ['point de fermeture', 3], ['3 points', 2], ['5 points', 2], ['1 point', 2], ['trois points', 2], ['cinq points', 2], ['a2p', 3],
    // marques
    ['bricard', 3], ['vachette', 3], ['fichet', 3], ['mul t lock', 3], ['heracles', 3], ['keso', 3],
    ['porte', 1], ['ouverture', 1], ['fermeture', 1], ['seuil', 1], ['huisserie', 1],
  ],
  Plomberie: [
    // le métier, les pièces
    ['plomb', 3], ['robinet', 3], ['robinetterie', 3], ['mitigeur', 3], ['chasse d eau', 3], ['chasse', 2], ['wc', 3], ['toilette', 3],
    ['siphon', 3], ['canalisation', 3], ['evier', 3], ['lavabo', 3], ['vasque', 3], ['douche', 3], ['douchette', 3], ['pommeau', 3],
    ['baignoire', 3], ['receveur', 3], ['bidet', 3], ['bonde', 3], ['trop plein', 3], ['cuvette', 3], ['abattant', 3], ['bati support', 3],
    ['mecanisme de chasse', 3], ['flotteur', 3], ['sanitaire', 3], ['sanibroyeur', 3], ['broyeur', 3], ['adoucisseur', 3], ['surpresseur', 3],
    ['pompe de relevage', 3], ['fosse septique', 3], ['fosse', 2], ['egout', 3], ['eaux usees', 3], ['eaux pluviales', 2], ['gouttiere', 2],
    ['tuyau', 3], ['tuyauterie', 3], ['tube cuivre', 3], ['cuivre', 2], ['multicouche', 3], ['tube per', 3], ['pvc', 2], ['flexible', 2],
    ['raccord', 1], ['nourrice', 2], ['colonne', 1], ['vanne', 2], ['robinet d arret', 3], ['reducteur de pression', 3], ['groupe de securite', 3],
    ['compteur d eau', 3], ['evacuation', 2], ['purgeur', 2], ['teflon', 2], ['etancheite', 2], ['calcaire', 2], ['joint', 1], ['silicone', 1],
    // chauffe-eau : de la plomberie
    ['chauffe eau', 5], ['mitigeur thermostatique', 5], ['cumulus', 3], ['ballon d eau chaude', 4], ['ballon eau chaude', 4], ['eau chaude', 2], ['eau froide', 2],
    // les situations d'appel
    ['fuite', 3], ['recherche de fuite', 4], ['degat des eaux', 3], ['degats des eaux', 3], ['infiltration', 2], ['remontee d eaux', 3],
    ['debouch', 3], ['curage', 3], ['hydrocurage', 3], ['arrivee d eau', 3], ['alimentation en eau', 3], ['coupure d eau', 3], ['arret d eau', 3],
    ['pression d eau', 3], ['lave linge', 2], ['lave vaisselle', 2], ['machine a laver', 2], ['odeur', 1], ['bouchon', 1], ['eau', 1],
    ['grohe', 3], ['hansgrohe', 3], ['geberit', 3], ['jacob delafon', 3], ['villeroy', 3], ['porcher', 3],
  ],
  'Électricité': [
    // le métier, les pièces
    ['elec', 3], ['disjoncteur', 3], ['differentiel', 3], ['tableau electrique', 4], ['tableau divisionnaire', 4],
    ['tableau general', 3], ['coffret electrique', 4], ['coffret de communication', 3], ['gtl', 3], ['fusible', 3], ['prise', 3],
    ['interrupteur', 3], ['va et vient', 3], ['variateur', 3], ['minuterie', 3], ['telerupteur', 3], ['douille', 3], ['transformateur', 3],
    ['ampoule', 3], ['luminaire', 3], ['plafonnier', 3], ['eclairage', 3], ['projecteur', 2], ['spot', 2], ['led', 2], ['applique', 1],
    ['cable', 2], ['fil electrique', 3], ['gaine', 1], ['goulotte', 3], ['moulure', 2], ['chemin de cable', 3], ['rallonge', 2],
    ['multiprise', 3], ['prolongateur', 3], ['boite de derivation', 3], ['domino', 2], ['parafoudre', 3], ['mise a la terre', 3],
    ['prise de terre', 3], ['terre', 1], ['rj45', 3], ['prise rj45', 4], ['prise tv', 3], ['antenne', 2], ['parabole', 2],
    // les situations d'appel
    ['panne de courant', 3], ['coupure de courant', 3], ['court circuit', 3], ['plus de courant', 3], ['plus d electricite', 4],
    ['disjoncte', 3], ['saute', 1], ['compteur electrique', 3], ['linky', 3], ['consuel', 3], ['mise aux normes', 1], ['nf c 15 100', 3],
    ['diagnostic electrique', 5], ['detecteur de fumee', 3], ['detecteur de mouvement', 3], ['detecteur de presence', 3], ['sonnette', 3],
    ['interphone', 2], ['visiophone', 2], ['portier', 2], ['alarme', 2], ['videosurveillance', 3], ['camera', 2], ['domotique', 3],
    ['borne de recharge', 3], ['irve', 3], ['wallbox', 3], ['photovoltaique', 3], ['panneau solaire', 3], ['onduleur', 3], ['groupe electrogene', 3],
    ['230v', 3], ['220v', 3], ['380v', 3], ['12v', 2], ['24v', 2], ['triphase', 3], ['monophase', 3], ['volt', 2], ['ampere', 2], ['watt', 2],
    ['legrand', 3], ['schneider', 3], ['hager', 3], ['tableau', 1], ['courant', 1],
  ],
  Chauffage: [
    // le métier, les pièces
    ['chauff', 3], ['chaudiere', 3], ['radiateur', 3], ['radiateur electrique', 5], ['thermostat', 3], ['bruleur', 3], ['circulateur', 3],
    ['pompe a chaleur', 3], ['pac', 2], ['plancher chauffant', 3], ['vase d expansion', 3], ['convecteur', 3], ['seche serviette', 3],
    ['ballon thermodynamique', 3], ['echangeur', 3], ['bouteille de decouplage', 3], ['vanne 3 voies', 3], ['vanne trois voies', 3],
    ['collecteur', 2], ['sonde', 2], ['manometre', 2], ['regulation', 2], ['programmateur', 2], ['resistance chauffante', 3], ['soupape', 2],
    ['robinet thermostatique', 4], ['detendeur', 3], ['ventouse', 2], ['conduit de fumee', 3], ['tubage', 2],
    // énergies, appareils
    ['gaz', 2], ['gaz de ville', 3], ['detecteur de gaz', 3], ['compteur gaz', 3], ['robinet gaz', 3], ['fioul', 3], ['pellet', 3], ['granule', 3],
    ['poele', 3], ['insert', 2], ['cheminee', 2], ['climatisation', 3], ['clim', 3], ['split', 2], ['vmc', 2], ['ventilation', 2], ['extracteur', 2],
    // les situations d'appel
    ['ramonage', 3], ['desembouage', 3], ['purge', 2], ['entretien chaudiere', 4], ['detartrage', 2], ['pression chaudiere', 3], ['plus de chauffage', 4],
    ['plus d eau chaude', 1], ['panne de chaudiere', 4], ['panne de chauffage', 4], ['radiateur froid', 4],
    ['atlantic', 3], ['thermor', 3], ['saunier duval', 3], ['de dietrich', 3], ['viessmann', 3], ['vaillant', 3], ['chaffoteaux', 3], ['frisquet', 3],
    ['elm leblanc', 3], ['ariston', 3], ['buderus', 3], ['weishaupt', 3], ['geminox', 3], ['remeha', 3], ['ferroli', 3], ['baxi', 3], ['riello', 3],
    ['daikin', 3], ['bosch', 1],
  ],
  Vitrerie: [
    ['vitr', 3], ['double vitrage', 3], ['simple vitrage', 3], ['triple vitrage', 3], ['survitrage', 3],
    ['miroir', 3], ['verre', 3], ['glace', 2], ['bris de glace', 3], ['baie vitree', 3], ['verriere', 3], ['pare brise', 3], ['paroi de douche', 2],
    ['velux', 2], ['fenetre', 1], ['joint de vitrage', 3], ['mastic', 1], ['vitre cassee', 4], ['vitrage securit', 3],
  ],
}

// Les racines contenant « electr » etc. ne doivent pas être prises pour un autre métier : on compare mot entier ou début de mot.
const compiled = Object.entries(VOCABULARY).map(([trade, words]) => ({
  trade,
  words: words.map(([stem, weight]) => ({ stem: strip(stem), weight })).filter((w) => w.stem),
}))

// Racine au début d'un mot (ou expression présente telle quelle, entre limites de mots).
function hits(text, stem) {
  const words = text.split(' ')
  if (stem.includes(' ')) {
    const parts = stem.split(' ')
    for (let i = 0; i + parts.length <= words.length; i++) {
      if (parts.every((p, k) => words[i + k] === p || (p.length >= 3 && words[i + k].startsWith(p)))) return true
    }
    return false
  }
  return words.some((word) => word.startsWith(stem) && (stem.length >= 4 || word === stem || word.length <= stem.length + 2))
}

// Poids de chaque métier dans un texte.
// Expressions qui contiennent un mot du vocabulaire sans rien dire du métier (« prise en charge », « prise de rendez-vous »).
const NEUTRAL = ['prise en charge', 'prise de rendez vous', 'prise de rdv', 'prise de contact', 'prise en main', 'prise de cote', 'prise de mesure', 'prise en compte', 'ouverture de dossier', 'ouverture de compte', 'fermeture de dossier']

export function tradeScores(text) {
  let t = strip(text)
  for (const n of NEUTRAL) t = t.split(n).join(' ')
  t = t.replace(/ +/g, ' ').trim()
  const scores = {}
  if (!t) return scores
  for (const { trade, words } of compiled) {
    let sum = 0
    for (const w of words) if (hits(t, w.stem)) sum += w.weight
    if (sum > 0) scores[trade] = sum
  }
  return scores
}

// Le métier d'un texte, ou null s'il n'y a pas d'indice net (au moins un mot de poids 2+, et pas d'égalité).
export function classifyText(text) {
  const entries = Object.entries(tradeScores(text)).sort((a, b) => b[1] - a[1])
  if (entries.length === 0) return null
  const [best, second] = entries
  if (best[1] < 2) return null
  if (second && second[1] === best[1]) return null
  return best[0]
}

// Métier « canonique » d'un type de fiche saisi à la main (« serrure », « Serrurier », « Plomberie  »…) ; null si inconnu.
export function canonicalTrade(type) {
  const t = String(type ?? '').trim()
  if (!t) return null
  const known = compiled.find((c) => strip(c.trade) === strip(t))
  return known?.trade ?? classifyText(t) ?? null
}

// Répartition d'un document par métier : [{ trade, share }] (parts qui font 1).
//  1. chaque ligne se classe d'après son texte ; le montant des lignes classées se répartit par métier ;
//  2. les lignes sans indice (main d'œuvre, déplacement…) suivent la répartition des autres ;
//  3. sans aucune ligne classée : le texte d'ensemble (notes), puis le type de la fiche, puis « Autre ».
export function documentTrades(doc, ficheType = null) {
  let items = []
  try {
    items = typeof doc.items === 'string' ? JSON.parse(doc.items || '[]') : (doc.items ?? [])
  } catch {
    items = []
  }
  const amount = (i) => Math.max(0, Number(i.quantity) * Number(i.unitPrice) || 0)
  const byTrade = new Map()
  let classified = 0
  for (const item of items) {
    const trade = classifyText(`${item.label ?? ''} ${item.description ?? ''}`)
    if (!trade) continue
    const a = amount(item)
    byTrade.set(trade, (byTrade.get(trade) ?? 0) + a)
    classified += a
  }
  if (byTrade.size > 0 && classified > 0) {
    return [...byTrade.entries()].map(([trade, a]) => ({ trade, share: a / classified }))
  }
  if (byTrade.size > 0) {
    // lignes classées mais à 0 € : à parts égales
    return [...byTrade.keys()].map((trade) => ({ trade, share: 1 / byTrade.size }))
  }
  const overall = classifyText(`${items.map((i) => `${i.label ?? ''} ${i.description ?? ''}`).join(' ')} ${doc.notes ?? ''}`) ?? canonicalTrade(ficheType)
  return [{ trade: overall ?? OTHER, share: 1 }]
}
