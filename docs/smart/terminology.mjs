// Structured, expandable legal terminology dictionary for Smart Lookup.
// Categories are deliberately explicit: each concept maps ordinary-language
// conduct descriptions to official statutory/regulatory language without
// unbounded synonym expansion. Pure data only (no DOM/Node APIs).
export const TERMINOLOGY_VERSION = 5

export const CONCEPT_EXCLUSIONS = {
  // Specific licensing/equipment contexts must not be swallowed by generic
  // vehicle-license or generic boating-impairment concepts.
  fishing_license_required: ['no_license', 'license_not_on_person', 'suspended_license'],
  fishing_limit_exceeded: ['no_license', 'license_not_on_person', 'suspended_license'],
  hunting_license_required: ['no_license', 'license_not_on_person', 'suspended_license'],
  hunting_season_violation: ['no_license', 'license_not_on_person', 'suspended_license'],
  boat_safety_equipment: ['bui'],
  boating_impairment: ['no_license', 'boat_safety_equipment'],
  no_lights: ['high_beam', 'headlamp_defect', 'single_beam'],
  high_beam: ['no_lights', 'headlamp_defect', 'single_beam'],
  headlamp_defect: ['no_lights', 'high_beam'],
  expired_registration: ['wrong_plate'],
  wrong_plate: ['expired_registration'],
  open_container: ['public_drinking'],
}

export const LEGAL_TERMINOLOGY = {
  traffic: {
    label: 'Traffic and motor vehicles',
    synonyms: {
      headlight: ['head lamp', 'headlight'],
      headlights: ['head lamps', 'headlights', 'lights'],
      headlamp: ['head lamp', 'headlight'],
      headlamps: ['head lamps', 'headlight', 'headlights'],
      dim: ['lower beams', 'low beams', 'dimmed'],
      brights: ['high beams', 'bright lights'],
      dws: ['driving while suspended', 'suspended license'],
      dwls: ['driving while suspended', 'suspended license'],
      reg: ['registration', 'regulation'],
      regs: ['registration', 'regulations'],
      dui: ['driving under the influence', 'impaired driving'],
      dwi: ['driving under the influence', 'impaired driving'],
      pfd: ['personal flotation device', 'life jacket'],
    },
    concepts: [],
  },
  vehicle_lighting: {
    label: 'Vehicle lighting conduct',
    synonyms: {
      headlight: ['head lamp'],
      headlights: ['head lamps'],
      headlamp: ['head lamp'],
      headlamps: ['head lamps'],
    },
    concepts: [],
  },
  wildlife: {
    label: 'Hunting, fishing, trapping and wildlife',
    synonyms: {
      angler: ['fisherman', 'person fishing'],
      fishing: ['angling', 'fishing'],
      hunting: ['hunting', 'hunt'],
      game: ['wildlife', 'game animals'],
      permit: ['license', 'tag'],
      pfd: ['life jacket', 'personal flotation device'],
    },
    concepts: [
      {
        id: 'fishing_license_required',
        phrases: ['license requirements', 'licenses permits and fees', 'fishing licenses permit fees'],
        docRegex: [/\blicen[cs]e requirements\b/, /\bfishing\b.{0,50}\blicen[cs]es?\b/],
        docBoosts: [{ re: /\blicen[cs]e requirements\b/, bonus: 10 }, { re: /\bkdwp fishing regulations\b.*\blicen[cs]e requirements\b/, bonus: 14 }, { re: /\bkdwp fishing regulations\b.*\bfishing licenses permit fees\b/, bonus: 10 }],
        q: [
          'fishing without a license', 'fishing without license', 'no fishing license', 'fishing without a permit',
          'no fishing permit', 'fished without a license', 'angler has no license', 'angler no license',
          'caught fish without fishing license', 'person fishing without valid license', 'no fishing permit while angling',
          'fishing license required', 'license to fish', 'unlicensed fishing', 'fishing no license',
        ],
      },
      {
        id: 'fishing_limit_exceeded',
        phrases: ['length and creel limits', 'locations length and creel limits', 'daily creel limit', 'creel limits', 'possession limit'],
        docRegex: [/\blength and creel limits?\b/, /\bdaily creel limit\b/],
        docBoosts: [{ re: /\blocations length and creel limits\b|\blength and creel limits\b/, bonus: 15 }],
        q: [
          'exceeding creel limit', 'over the daily creel limit', 'over creel limit', 'creel limit exceeded',
          'too many fish kept', 'kept too many fish', 'possession limit exceeded', 'over bag limit fishing',
          'exceeded bag limit fishing', 'over the fish limit', 'too many fish over limit',
        ],
      },
      {
        id: 'hunting_license_required',
        phrases: ['hunting licenses', 'hunting license requirements', 'hunting licenses all resident hunters'],
        docRegex: [/\bhunting licen[cs]es?\b/],
        docBoosts: [{ re: /\bhunting licenses\b/, bonus: 10 }, { re: /\bkdwp hunting\b.*\bhunting licenses\b/, bonus: 14 }],
        q: [
          'hunting without a license', 'hunting without license', 'no hunting license', 'hunting without permit',
          'hunting without a permit', 'hunter has no license', 'hunter lacked license', 'person hunting without a license',
          'person hunting without required hunting license', 'hunting license required', 'unlicensed hunting',
        ],
      },
      {
        id: 'hunting_season_violation',
        phrases: ['when to hunt', 'hunting seasons', 'open season', 'closed season', 'season dates', 'hunting season'],
        docRegex: [/\bwhen to hunt\b|\bclosed season\b|\bopen season\b/],
        docBoosts: [{ re: /\bwhen to hunt\b|\bsmall game seasons\b/, bonus: 12 }],
        q: [
          'hunting out of season', 'hunting outside authorized season', 'hunting outside season', 'closed season hunting',
          'hunting during closed season', 'hunted out of season', 'hunting before season opens', 'hunting season closed',
          'hunting in closed season', 'hunted during closed season',
        ],
      },
      {
        id: 'trapping_license_required',
        phrases: ['trapping license', 'furharvesting license', 'furharvester license'],
        q: ['trapping without a license', 'no trapping license', 'trapping without license', 'unlicensed trapping'],
      },
    ],
  },
  boating: {
    label: 'Boating and water safety',
    synonyms: {
      boat: ['vessel', 'watercraft'],
      pfd: ['personal flotation device', 'life jacket', 'life vest'],
      lifejacket: ['life jacket', 'personal flotation device', 'pfd'],
      'life jackets': ['life jacket', 'personal flotation device', 'pfd'],
      'life jacket': ['life jackets', 'personal flotation device', 'pfd'],
      bui: ['boating under the influence', 'boating while intoxicated'],
    },
    concepts: [
      {
        id: 'boat_safety_equipment',
        phrases: ['personal flotation devices', 'equipment requirements', 'required boating equipment', 'life jackets registration'],
        docRegex: [/\bpersonal flotation devices?\b|\bequipment requirements\b|\brequired boating equipment\b/],
        docBoosts: [{ re: /\bpersonal flotation devices?\b|\brequired boating equipment\b/, bonus: 12 }],
        q: [
          'boating without life jacket', 'no personal flotation device', 'no pfd on boat', 'no pfd',
          'without required safety equipment', 'operating boat without required safety equipment',
          'boat missing life jackets', 'no life jackets on vessel', 'no life jackets', 'boat without life jackets',
          'boat operator without personal flotation devices', 'lacked required boat equipment', 'boat safety equipment missing',
          'no life jacket', 'life jacket required', 'personal flotation device required', 'no personal flotation device', 'no personal flotation devices',
          'without personal flotation device', 'without personal flotation devices', 'person without life jacket', 'without life jacket', 'without life jackets', 'boat without life jacket', 'boat operator without personal flotation devices', 'boat operator without personal flotation devices aboard', 'no life jackets on vessel', 'missing life jackets', 'boat missing life jackets',
          /\b(?:no|without|missing|lack(?:ing)?)\b[^.]{0,45}\b(?:personal flotation devices?|life jackets?|pfd)\b/,
        ],
      },
      {
        id: 'boating_impairment',
        phrases: ['boating under the influence', 'operating vessel under influence', 'boating under influence'],
        docRegex: [/\bboating under the influence\b|\boperating vessel under influence\b/],
        q: ['boating under the influence', 'bui', 'operating boat while impaired', 'drunk boating', 'operator intoxicated while boating', 'boat bui', 'operating boat under influence', 'boating while intoxicated', 'operator intoxicated while boating'],
      },
    ],
  },
  alcohol: {
    label: 'Alcohol and cereal malt beverage',
    synonyms: {
      mip: ['minor in possession', 'underage drinking'],
      cmb: ['cereal malt beverage', '3.2 beer'],
    },
    concepts: [
      {
        id: 'minor_possession_alcohol',
        phrases: ['buy consume or possess alcohol', 'minor in possession', 'underage possession', 'purchase or attempt to purchase'],
        docRegex: [/\bminor in possession\b|\bbuy consume or possess alcohol\b/],
        q: ['minor in possession of alcohol', 'mip', 'underage drinking', 'minor possessing alcohol', 'underage possession of alcohol', 'minor with alcohol', 'person under 21 with alcohol'],
      },
    ],
  },
  procedure: {
    label: 'Criminal procedure and courts',
    synonyms: {
      fta: ['failure to appear', 'missed court'],
      pfa: ['protection from abuse', 'restraining order'],
      po: ['protection order'],
    },
    concepts: [
      {
        id: 'failure_appear_court',
        phrases: ['failure to appear', 'failed to appear in court', 'missed court date', 'court appearance'],
        q: ['failure to appear', 'fta', 'missed court date', 'did not show up for court', 'failed to appear in court', 'skipped court'],
      },
      {
        id: 'protection_order_violation',
        phrases: ['protection order', 'protection from abuse', 'violated protection order', 'restraining order'],
        q: ['violated protection order', 'violated pfa', 'violated restraining order', 'protection order violation', 'contacted protected person'],
      },
    ],
  },
  criminal: {
    label: 'Criminal offenses and property',
    synonyms: {
      shoplifter: ['shoplifting', 'theft'],
      punched: ['hit', 'struck'],
      threatened: ['criminal threat', 'assault'],
    },
    concepts: [],
  },
  parks_public_lands: {
    label: 'Parks and public lands',
    synonyms: { park: ['public land', 'state park', 'wildlife area'] },
    concepts: [
      {
        id: 'park_rule_violation',
        phrases: ['state park regulations', 'public land regulations', 'park rules', 'camping regulations', 'park permit'],
        q: ['violated park rules', 'camping without permit in park', 'state park regulation violation', 'public land rules', 'park hours violation'],
      },
    ],
  },
  search_seizure_procedure: {
    label: 'Arrest, search and seizure, criminal procedure',
    synonyms: { miranda: ['custodial interrogation', 'rights warning'], warrant: ['arrest warrant', 'search warrant'] },
    concepts: [
      {
        id: 'search_warrant_procedure',
        phrases: ['search warrant', 'arrest warrant', 'probable cause', 'consent search', 'inventory search'],
        q: ['search warrant requirements', 'arrest warrant', 'probable cause for search', 'consent to search', 'inventory search vehicle'],
      },
    ],
  },
}

export const TERMINOLOGY_CONCEPTS = Object.values(LEGAL_TERMINOLOGY).flatMap((c) => c.concepts ?? [])
export const TERMINOLOGY_SYNONYMS = Object.assign({}, ...Object.values(LEGAL_TERMINOLOGY).map((c) => c.synonyms ?? {}))
