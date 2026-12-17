export type Role = 'USER' | 'ADMIN';
export type Lang = 'ko' | 'en' | 'vi';
export type ReadingStatus = 'UNREAD' | 'READING' | 'COMPLETED';
export type VenueRank = 'A*' | 'A' | 'B' | 'C';
export type ProcessingStatus =
  | 'METADATA_ONLY'
  | 'UPLOADING'
  | 'PENDING'
  | 'PROCESSING'
  | 'READY'
  | 'FAILED';

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  preferredLanguage: Lang;
  quotaBytes?: number;
  usedBytes?: number;
  createdAt?: string;
}

export interface CollectionItem {
  id: number;
  ownerId: number;
  parentId: number | null;
  name: string;
  description: string;
  color: string;
  paperCount: number;
  children?: CollectionItem[];
}

export interface TagItem {
  id: number;
  ownerId: number;
  name: string;
  color: string;
  paperCount: number;
}

export interface ReadingProgress {
  status: ReadingStatus;
  currentPage: number;
  totalPages: number | null;
  progressPercent: number;
  lastReadAt: string | null;
  completedAt: string | null;
}

export interface PaperVersion {
  id: number;
  versionNumber: number;
  status: string;
  changeNote: string;
  errorMessage: string | null;
  createdAt: string;
  processedAt: string | null;
  file: {
    id: number;
    originalFilename: string;
    sizeBytes: number;
    sha256: string;
    pageCount: number | null;
    storageVerified: boolean;
    uploadState: string;
  };
}

export interface Paper {
  id: number;
  ownerId: number;
  title: string;
  abstract: string;
  publicationYear: number | null;
  venue: string;
  doi: string | null;
  arxivId: string | null;
  keywords: string[];
  sourceUrl: string;
  authorsText: string;
  authors: string[];
  isFavorite: boolean;
  processingStatus: ProcessingStatus;
  processingError: string | null;
  pdfVerified: boolean;
  currentVersionId: number | null;
  fileSha256: string | null;
  version: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  reading: ReadingProgress;
  collections: { id: number; name: string; color: string }[];
  tags: { id: number; name: string; color: string }[];
  noteCount: number;
  fileSizeBytes: number | null;
  pageCount: number | null;
  citationCount: number | null;
  venueIf2yr: number | null;
  venueRank: VenueRank | null;
  openalexId?: string | null;
  metricsSource?: string | null;
  metricsUpdatedAt?: string | null;
  originalFilename?: string | null;
  hasPdf?: boolean;
  versions?: PaperVersion[];
}

export interface ResearchNote {
  id: number;
  paperId: number;
  ownerId: number;
  title: string;
  contentMarkdown: string;
  researchProblem: string;
  motivation: string;
  proposedMethod: string;
  contributions: string;
  experimentalResults: string;
  limitations: string;
  futureWork: string;
  researchIdeas: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaperRelation {
  id: number;
  sourcePaperId: number;
  sourceTitle: string;
  sourceYear: number | null;
  targetPaperId: number;
  targetTitle: string;
  targetYear: number | null;
  direction: 'OUTGOING' | 'INCOMING';
  relationType: 'CITES' | 'EXTENDS' | 'CONTRADICTS' | 'SURVEYS' | 'RELATED';
  reason: string;
  createdAt: string;
}

export interface DashboardData {
  summary: {
    totalPapers: number;
    favoritePapers: number;
    trashedPapers: number;
    totalNotes: number;
    totalCitations?: number;
    readingCounts: Record<ReadingStatus, number>;
    processingCounts: Record<string, number>;
    venueRankCounts?: Record<'A*' | 'A' | 'B' | 'C' | 'UNRANKED', number>;
  };
  storage: {
    usedBytes: number;
    quotaBytes: number;
    usagePercent: number;
  };
  collections: { id: number; name: string; color: string; parentId: number | null; paperCount: number }[];
  recentAdded: {
    id: number;
    title: string;
    authorsText: string;
    publicationYear: number | null;
    venue: string;
    venueRank?: VenueRank | null;
    citationCount?: number | null;
    processingStatus: ProcessingStatus;
    readingStatus: ReadingStatus;
    isFavorite: boolean;
    createdAt: string;
  }[];
  recentRead: {
    id: number;
    title: string;
    authorsText: string;
    publicationYear: number | null;
    venue: string;
    readingStatus: ReadingStatus;
    currentPage: number;
    totalPages: number | null;
    progressPercent: number;
    lastReadAt: string;
  }[];
  activity: { day: string; events: number }[];
}

export interface ReadingHistoryItem {
  id: number;
  paperId: number;
  paperTitle: string;
  publicationYear: number | null;
  venue: string;
  fromStatus: string | null;
  toStatus: ReadingStatus;
  pageNumber: number | null;
  progressPercent: number | null;
  recordedAt: string;
}

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface PaperSummarySection {
  heading: string;
  keyPoints: string[];
}

export interface OutlookItem {
  point: string;
  quote: string;
}

/** A null list means "could not be determined"; an empty list means the paper states none. */
export interface PaperOutlook {
  limitations: OutlookItem[] | null;
  futureWork: OutlookItem[] | null;
}

export interface PaperSummary {
  id: number | null;
  paperId: number;
  paperVersionId: number | null;
  language: Lang;
  overview: string;
  sections: PaperSummarySection[];
  outlook: PaperOutlook | null;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  truncated: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LlmQuotaInfo {
  usedToday: number;
  dailyLimit: number;
  remainingToday: number;
  tokensUsedToday: number;
  dailyTokenBudget: number;
  remainingTokensToday: number;
  geminiConfigured: boolean;
  cooldownSeconds: number;
}

export interface PaperSummaryResponse {
  summary: PaperSummary | null;
  cached: boolean;
  fallback: boolean;
  warningCode: string | null;
  hasContent?: boolean;
  processingStatus?: ProcessingStatus;
  quota: LlmQuotaInfo;
}
