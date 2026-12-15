import { normalizeDoi, normalizeArxivId } from './normalizers.js';

/**
 * Authoritative open CORE CS Conference & Top Venue Ranking lookup.
 * Rules:
 * - Preprints (arXiv, bioRxiv, CoRR, SSRN) ALWAYS return null.
 * - Unrecognized / ambiguous venues return null (NEVER fabricate a rank).
 * - Ordered from highest rank (A*) down to C; patterns use word boundaries
 *   and venue-qualified matching to prevent false positives on common English words.
 */
const PREPRINT_PATTERN = /\b(arxiv|biorxiv|medrxiv|ssrn|corr|preprint|research\s+square)\b/i;

const VENUE_RANK_RULES = [
  // === A* (CORE A* Flagship Conferences & Top-tier Journals) ===
  {
    rank: 'A*',
    patterns: [
      // Operating Systems, Architecture, Systems, Storage, Networking, Security
      /\bSOSP\b/i,
      /symposium on operating systems principles/i,
      /\bOSDI\b/i,
      /operating systems design and implementation/i,
      /\bASPLOS\b/i,
      /architectural support for programming languages/i,
      /\bISCA\b/i,
      /international symposium on computer architecture/i,
      /\b(?:IEEE\/ACM\s+)?MICRO(?:\s*['’]?\d{2,4})?\b/,
      /symposium on microarchitecture/i,
      /\bHPCA\b/i,
      /high[- ]performance computer architecture/i,
      /\bSIGCOMM\b/i,
      /\bNSDI\b/i,
      /networked systems design and implementation/i,
      /\bUSENIX\s+ATC\b/i,
      /usenix annual technical conference/i,
      /\bUSENIX\s+FAST\b/i,
      /\bFAST\s*['’]?\d{2,4}\b/,
      /file and storage technologies/i,
      /\bEuroSys\b/i,
      /european conference on computer systems/i,
      /\bIEEE\s+S&P\b/i,
      /ieee symposium on security and privacy/i,
      /\b(?:ACM\s+)?CCS\b/,
      /computer and communications security/i,
      /\bUSENIX\s+Security\b/i,
      /\bNDSS\b/i,
      /network and distributed system security/i,
      /\bMobiCom\b/i,
      /\bMobiSys\b/i,
      /\bSenSys\b/i,
      /\bSIGMETRICS\b/i,
      /\bINFOCOM\b/i,
      /\b(?:IEEE\/ACM\s+)?SC\s*['’]?\d{2,4}\b/,
      /international conference for high performance computing.*networking.*storage/i,
      // AI, ML, Vision, NLP, Data Mining, Databases
      /\bNeurIPS\b/i,
      /\bNIPS\b/,
      /neural information processing systems/i,
      /\bICML\b/i,
      /international conference on machine learning/i,
      /\bICLR\b/i,
      /international conference on learning representations/i,
      /\bAAAI\b/i,
      /\bIJCAI\b/i,
      /\bCVPR\b/i,
      /computer vision and pattern recognition/i,
      /\bICCV\b/i,
      /international conference on computer vision/i,
      /\bECCV\b/i,
      /european conference on computer vision/i,
      /\b(?:Annual Meeting of the )?ACL\b/,
      /association for computational linguistics/i,
      /\bEMNLP\b/i,
      /empirical methods in natural language processing/i,
      /\b(?:SIG)?KDD\b/i,
      /knowledge discovery and data mining/i,
      /\b(?:WWW|TheWebConf)\b/i,
      /the web conference/i,
      /\bSIGIR\b/i,
      /\bP?VLDB\b/i,
      /very large data bases/i,
      /\bSIGMOD\b/i,
      /\bPODS\b/i,
      /\bICDE\b/i,
      // PL, Software Engineering, HCI, Theory, Graphics, Robotics
      /\bPOPL\b/i,
      /\bPLDI\b/i,
      /\bOOPSLA\b/i,
      /\bICSE\b/i,
      /\b(?:ESEC\/)?FSE\b/i,
      /foundations of software engineering/i,
      /\bASE\b/,
      /automated software engineering/i,
      /\b(?:ACM\s+)?CHI\b/,
      /human factors in computing systems/i,
      /\bUIST\b/i,
      /\bCSCW\b/i,
      /\bSIGGRAPH\b/i,
      /\bSTOC\b/i,
      /\bFOCS\b/i,
      /\bSODA\b/i,
      /\bLICS\b/i,
      /\bCAV\b/,
      /computer aided verification/i,
      /\bCRYPTO\b/,
      /\bEUROCRYPT\b/i,
      /\bRSS\b/,
      /robotics: science and systems/i,
      /\bICRA\b/i,
      /international conference on robotics and automation/i,
      // Flagship Journals
      /^Nature(?:\s+(?:Machine Intelligence|Communications|Electronics))?$/i,
      /^Science(?:\s+Robotics)?$/i,
      /\bTPAMI\b/i,
      /transactions on pattern analysis and machine intelligence/i,
      /\bJMLR\b/i,
      /journal of machine learning research/i,
      /acm transactions on computer systems/i,
      /ieee transactions on computers/i,
      /\bTCAD\b/i,
      /transactions on computer[- ]aided design/i,
      /\bIEEE\s+Micro\b/i,
      /communications of the acm/i,
      /journal of the acm/i,
    ],
  },

  // === A (CORE A Major International Conferences & Leading Journals) ===
  {
    rank: 'A',
    patterns: [
      /\bSoCC\b/i,
      /symposium on cloud computing/i,
      /\bMiddleware\b/i,
      /\bDSN\b/,
      /dependable systems and networks/i,
      /\bHotOS\b/i,
      /\bHotNets\b/i,
      /\bCoNEXT\b/i,
      /\bIMC\b/,
      /internet measurement conference/i,
      /\bIPDPS\b/i,
      /\bPPoPP\b/i,
      /\bPACT\b/,
      /\bCGO\b/i,
      /\bICS\b/,
      /\bDAC\b/,
      /design automation conference/i,
      /\bICCAD\b/i,
      /\b(?:ACM\/SIGDA\s+)?FPGA(?:\s*['’]?\d{2,4})?\b/,
      /symposium on field[- ]programmable gate arrays/i,
      /\bDATE\b/,
      /design, automation &? ?test in europe/i,
      /\bFCCM\b/i,
      /field[- ]programmable custom computing machines/i,
      /\bFPL\b/i,
      /field[- ]programmable logic and applications/i,
      /\bNAACL\b/i,
      /\bCOLING\b/i,
      /\bEACL\b/i,
      /\bAISTATS\b/i,
      /\bUAI\b/,
      /\bCOLT\b/,
      /\bBMVC\b/i,
      /\bWACV\b/i,
      /\bACM\s*MM\b/i,
      /acm international conference on multimedia/i,
      /\bCIKM\b/i,
      /\bWSDM\b/i,
      /\bICDM\b/i,
      /\bEDBT\b/i,
      /\bCIDR\b/i,
      /\bISSTA\b/i,
      /\bESOP\b/i,
      /\bRTSS\b/i,
      /\bEMSOFT\b/i,
      /\bIROS\b/i,
      /\bCoRL\b/i,
      /transactions on parallel and distributed systems/i,
      /\bTPDS\b/i,
      /transactions on knowledge and data engineering/i,
      /\bTKDE\b/i,
      /transactions on software engineering/i,
      /transactions on visualization and computer graphics/i,
      /\bTVCG\b/i,
      /acm transactions on graphics/i,
      /transactions on architecture and code optimization/i,
      /\bTACO\b/,
      /transactions on very large scale integration/i,
      /\bTVLSI\b/i,
      /transactions on reconfigurable technology and systems/i,
      /\bTRETS\b/i,
    ],
  },

  // === B (CORE B Established International Conferences & Journals) ===
  {
    rank: 'B',
    patterns: [
      /\bCCGrid\b/i,
      /\bIEEE\s+CLOUD\b/i,
      /\bICDCS\b/i,
      /\bSRDS\b/i,
      /\bLCTES\b/i,
      /\bCODES\+ISSS\b/i,
      /\bIC?FPT\b/i,
      /field[- ]programmable technology/i,
      /\bASAP\b/,
      /\bISCAS\b/i,
      /\bGLSVLSI\b/i,
      /\bAPSys\b/i,
      /\bSYSTOR\b/i,
      /\bICPP\b/i,
      /\bIEEE\s+Cluster\b/i,
      /\bEuro-Par\b/i,
      /\bHiPC\b/i,
      /\bICPR\b/i,
      /\bICIP\b/i,
      /\bICASSP\b/i,
      /\bPAKDD\b/i,
      /\bDASFAA\b/i,
      /\bECIR\b/i,
      /\bDEXA\b/i,
      /\bCAiSE\b/i,
      /\bICSME\b/i,
      /\bSANER\b/i,
      /\bMSR\b/,
      /\bISSRE\b/i,
      /\bACM\s+SAC\b/i,
      /\bCOMPSAC\b/i,
      /\bGLOBECOM\b/i,
      /\bIEEE\s+ICC\b/i,
      /\bWCNC\b/i,
      /\bPIMRC\b/i,
    ],
  },

  // === C (CORE C Regional / General Open Venues) ===
  {
    rank: 'C',
    patterns: [
      /\bIEEE\s+Access\b/i,
      /\bICOIN\b/i,
      /\bICTC\b/i,
      /\bITNG\b/i,
      /^Sensors$/i,
      /^Electronics$/i,
      /^Applied Sciences$/i,
    ],
  },
];

/**
 * Classify a venue string into CORE-aligned rank ('A*', 'A', 'B', 'C') or null.
 * Never fabricates a rank for preprints or unrecognized venues.
 */
export function classifyVenueRank(rawVenue) {
  const venue = String(rawVenue || '').trim();
  if (!venue) return null;

  // Preprint-only venues (unless venue also explicitly names a published conference)
  const strippedPreprint = venue.replace(PREPRINT_PATTERN, '').replace(/[\s\-:,;/()]+/g, '').trim();
  if (!strippedPreprint) {
    return null;
  }

  for (const group of VENUE_RANK_RULES) {
    for (const pattern of group.patterns) {
      if (pattern.test(venue)) {
        return group.rank;
      }
    }
  }
  return null;
}

/**
 * Extract authoritative DOI and arXiv ID from PDF extracted text (typically first 1-2 pages).
 */
export function extractIdentifiersFromText(rawText) {
  const sample = String(rawText || '').slice(0, 6000);
  if (!sample) {
    return { doi: null, arxivId: null };
  }

  let doi = null;
  const doiRegex = /\b(10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]+)/g;
  let doiMatch;
  while ((doiMatch = doiRegex.exec(sample)) !== null) {
    const cleaned = doiMatch[1].replace(/[.,;:)\]}>]+$/, '');
    const normalized = normalizeDoi(cleaned);
    // Avoid trivial false positives and arXiv-wrapper DOIs if a publisher DOI exists later
    if (normalized && normalized.length >= 9) {
      doi = normalized;
      if (!normalized.startsWith('10.48550/arxiv.')) {
        break;
      }
    }
  }

  let arxivId = null;
  const arxivPatterns = [
    /\barXiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)/i,
    /\barxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?)/i,
    /\barXiv:\s*([a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?)/i,
  ];
  for (const rx of arxivPatterns) {
    const m = sample.match(rx);
    if (m && m[1]) {
      arxivId = normalizeArxivId(m[1]);
      if (arxivId) break;
    }
  }

  // If DOI is an arXiv DOI (10.48550/arXiv.2309.06180), derive arxivId too
  if (!arxivId && doi && doi.startsWith('10.48550/arxiv.')) {
    arxivId = normalizeArxivId(doi.slice('10.48550/arxiv.'.length));
  }

  return { doi, arxivId };
}

/**
 * Compute strict token-overlap similarity between two paper titles (0.0 to 1.0).
 * Used to verify title-based OpenAlex searches so metrics from an unrelated paper are NEVER attached.
 */
export function computeTitleSimilarity(titleA, titleB) {
  const tokenize = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFKC')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);

  const tokensA = tokenize(titleA);
  const tokensB = tokenize(titleB);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const normA = tokensA.join(' ');
  const normB = tokensB.join(' ');
  if (normA === normB) return 1;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection += 1;
  }

  // Dice coefficient (strict, symmetric)
  return (2 * intersection) / (setA.size + setB.size);
}
