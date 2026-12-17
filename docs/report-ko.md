# ResearchHub — 개인 연구 논문 관리 웹서비스

> **웹서비스설계 2026학년도 2학기 Term Project**  
> 개인 연구자가 논문을 수집·분류·열람·기록·인용하는 전 과정에서 데이터 무결성, 동시성 제어, 비동기 PDF 처리를 서버와 데이터베이스 차원에서 보장하는 웹서비스

| 항목 | 내용 |
|---|---|
| **학번** | 202410034 |
| **이름** | 승연 |
| **진행 형태** | 개인 |
| **사용 기술** | Vue 3, TypeScript, Vite, Node.js, Express 5, PostgreSQL 16, MinIO, Redis 7, BullMQ, PDF.js, Docker Compose, nginx, OpenAlex API, Google Gemini API |
| **GitHub** | `github.com/nguyenthingocduyen0405/research_lib` |
| **커밋 SHA** | LMS 제출란에 기재 (이 보고서를 포함한 최종 커밋) |
| **배포 주소** | `http://s.jedutools.io:23104` (JCloud, Ubuntu 24.04) |
| **API 문서** | `/api-docs` (OpenAPI 3.0 Swagger UI) |
| **작성일** | 2026년 12월 15일 (최종 수정 12월 17일) |

---

## 01. 서비스 소개와 범위

### 해결하려는 문제
대학원·학부 연구 과정에서 수집하는 논문 PDF는 보통 로컬 폴더와 브라우저 탭에 흩어져 관리됩니다. 같은 논문을 중복 저장하거나, 메타데이터가 누락되고, 어디까지 읽었는지 추적하지 못하며, 여러 기기에서 연구 노트를 동시에 편집하다 내용이 덮어씌워지는 문제가 반복됩니다.

**ResearchHub**는 단순한 CRUD 게시판이 아니라, 논문 업로드·검증·비동기 본문 인덱싱·계층 컬렉션·구조화 연구 노트·읽기 추적·인용 내보내기까지의 전 과정에서 지켜야 할 **10가지 핵심 업무 규칙(R1~R10)** 과 **8가지 동시성·정합성·복구 시나리오**를 백엔드 서비스 계층과 PostgreSQL 제약조건이 최종적으로 강제하는 개인 연구 논문 관리 웹서비스입니다. 화면은 사용자가 상태를 이해하고 조작하도록 돕고, 허용과 거부의 최종 판단은 서버와 DB가 수행합니다.

### 사용자와 역할
| 역할 | 할 수 있는 일 |
|---|---|
| **비로그인** | 회원가입, 로그인, 헬스 체크(`/api/health`), OpenAPI 문서(`/api-docs`) 조회 |
| **일반 연구자 (`USER`)** | 본인 전용 논문 라이브러리 전체 기능: PDF 단일/다중 업로드, DOI(Crossref)·arXiv 메타데이터 가져오기, 브라우저 내 PDF.js 열람 및 다운로드, 메타데이터 편집, 다중 버전 관리(`v1, v2...`), 소프트 삭제·휴지통 복원·영구 삭제, 계층 컬렉션/태그/즐겨찾기, 읽기 상태(`UNREAD/READING/COMPLETED`)·페이지·이력 추적, 구조화 8필드 + Markdown 연구 노트, AI 목차별 요약(한국어·영어·베트남어), 연관 논문 연결, BibTeX/RIS 단일·일괄 내보내기, 대시보드. **타인의 비공개 자료에는 절대 접근 불가(403 FORBIDDEN).** |
| **관리자 (`ADMIN`)** | 시스템 전체 현황 조회(`/api/admin/overview`), 감사 로그 조회(`/api/admin/audit-logs`), PostgreSQL↔MinIO↔Redis 고아 파일·미등록 작업·쿼터 정합성 조정(`/api/admin/reconcile`). |

> **설계상 중요한 점.** 권한 검사는 역할(`USER`/`ADMIN`)만으로 끝나지 않습니다. 모든 논문·컬렉션·태그·노트·연관관계·PDF 스트림 API는 요청자 ID와 대상 데이터의 `owner_id` 일치 여부를 서버에서 매번 검증합니다(규칙 R2).

### 구현한 기능
- **인증·보안**: bcrypt(cost 10) 비밀번호 해시, JWT 발급 및 검증, helmet 보안 헤더, rate limiting, DOMPurify 기반 Markdown XSS 방어, PDF 내부 JavaScript 실행 차단(`isEvalSupported: false`)
- **논문 및 PDF 관리**: 단일/다중 PDF 업로드, Crossref(DOI) 및 arXiv 공식 API 메타데이터 조회(추출 불가 시 임의 생성 금지), 브라우저 내장 PDF.js 뷰어 및 다운로드, 버전 히스토리 관리, 휴지통(소프트 삭제·복원·영구 삭제 및 용량 회수)
- **비동기 PDF 처리와 학술 지표 보강**: BullMQ 워커가 MinIO의 PDF와 SHA-256 해시를 확인한 뒤 `pdfjs-dist`로 페이지 수, 본문, 메타데이터를 추출하고 PostgreSQL 전문 검색 인덱스를 갱신합니다. DOI·arXiv ID·제목으로 OpenAlex에서 논문 인용 수와 게재지의 2년 평균 피인용 수를 조회합니다. 게재지 등급은 CORE 학회 등급을 참고한 내부 규칙으로 분류하며, 일치하는 규칙이 없으면 비워 둡니다. 조회 실패 시에도 PDF 처리는 계속됩니다.
- **AI 목차별 요약**: PDF 원문 옆에 논문의 목차별 핵심 내용을 사용자가 선택한 언어로 실시간 표시합니다. 저자가 직접 밝힌 **한계점과 향후 연구**는 원문 인용문과 함께 따로 정리하며, 서버가 인용문이 실제 논문에 있는지 확인한 항목만 보여 줍니다. 요약은 DB에 저장해 다시 열 때 AI를 호출하지 않고, AI를 사용할 수 없을 때는 원문에서 추출한 목차 개요로 대체합니다.
- **동시성 및 분산 정합성 제어**: 부분 유일 인덱스(R1), `storage_quotas FOR UPDATE` 행 잠금(R3), 낙관적 잠금 `version`(R6), 결정적 `jobId` 멱등성(R7), 고정 순서 잠금 + `WITH RECURSIVE` 순환 방지(R8), Two-Phase State + 보상(Compensation) + **Transactional Outbox Relay** + 사후 정합성 조정(Reconciliation)
- **검증 체계**: 실제 PostgreSQL 16 + Redis 7 + MinIO 연동 자동 테스트 **34건**(단위 13 + 통합 13 + 동시성/장애 주입/Outbox 복구 8), 기본 부하 테스트(200 req / concurrency 20), 실제 Chrome Playwright E2E 10건 및 화면 캡처

### 이번 버전에서 구현하지 않은 기능과 이유
| 기능 | 제외한 이유 |
|---|---|
| Semantic Search / 인용 그래프 시각화 | 핵심 업무 규칙·동시성·백그라운드 파이프라인과 AI 요약의 안정성에 집중했습니다. `papers.full_text`와 `paper_relations`를 이미 저장하므로 향후 `pgvector` 등으로 확장할 수 있습니다. |
| 스캔 이미지 PDF OCR | 텍스트 레이어가 포함된 학술 PDF를 우선 지원합니다. 스캔 문서 OCR은 별도 워커 큐로 확장 가능합니다. |
| 관리자 전용 웹 화면 | 관리자 기능은 RBAC이 적용된 REST API로 구현·검증했으며, 화면은 연구자 워크스페이스 완성도에 집중했습니다. |
| 서버측 JWT 강제 무효화(블랙리스트) | 로그아웃 시 브라우저 토큰 삭제 및 감사 로그 기록 방식으로 구현했으며, 운영 확장 과제로 남겼습니다. |

---

## 02. 시스템 설계

### 전체 구조 (Modular Monolith + Background Worker)
불필요한 마이크로서비스나 Kubernetes를 도입하지 않고, 단일 코드베이스로 유지보수성과 배포 재현성을 확보하면서 무거운 PDF 처리를 분리하는 **모듈러 모놀리스 API + 독립 백그라운드 워커** 구조를 채택했습니다.

![도식 1. ResearchHub 시스템 아키텍처](./diagrams/architecture.svg)
*도식 1. Express는 요약 요청 시 Gemini에 논문 텍스트를 보내고 결과를 브라우저로 스트리밍합니다. OpenAlex는 API 서버의 메타데이터 조회와 워커의 PDF 처리에 모두 쓰입니다. 워커는 PostgreSQL의 `processing_jobs`를 확인해 Redis 큐에서 누락된 작업을 복구합니다.*

| 계층 | 사용 기술 | 맡은 일 |
|---|---|---|
| 사용자 화면 | Vue 3, TypeScript, Vite, PDF.js | 3단 학술 워크스페이스, PDF 뷰어, 낙관적 잠금 충돌 안내, 동일 출처 `/api` 호출 |
| 리버스 프록시 | nginx 1.27 | 빌드된 SPA 제공 및 `/api`, `/api-docs` 요청을 Express로 전달 (CORS 의존 제거) |
| API 서버 | Node.js, Express 5 | 인증·소유권·업무 규칙 R1~R10 검증, 트랜잭션·잠금 제어, OpenAPI 3.0 문서 제공, AI 요약 스트리밍(SSE) |
| 백그라운드 워커 | Node.js, BullMQ, `pdfjs-dist` | 비동기 MinIO 무결성 검증, PDF 텍스트 추출, FTS 인덱싱, Outbox Relay(30초)·Reconciler(15분) |
| 데이터베이스 | PostgreSQL 16 | 정규화 스키마, 제약조건·부분 유일 인덱스, 행 잠금, `tsvector` GIN 전문 검색, 감사 로그 |
| 오브젝트 스토리지 | MinIO (S3 호환) | 버전별 PDF 바이너리 저장 (`users/{uid}/papers/{pid}/v{n}/{uuid}.pdf`) |
| 작업 큐 | Redis 7 + BullMQ | 결정적 `jobId` 중복 방지, 지수 백오프 재시도(최대 3회), stalled job 감지 |
| 외부 서비스 | Gemini, OpenAlex, Crossref, arXiv | 논문 요약, 인용 지표 및 서지 정보 조회. Gemini API 키는 서버에서만 관리 |

### 상태 전이도
문서 처리 상태(`papers.processing_status`)와 읽기 상태(`reading_progress.status`)를 따로 관리합니다.

![도식 2. 문서 처리 상태 및 읽기 상태 전이도](./diagrams/state-machine.svg)
*도식 2. 핵심 상태 전이도. 왼쪽은 문서 처리 수명주기(`papers.processing_status`), 오른쪽은 개인 읽기 진행 상태(`reading_progress.status`)입니다. 허용되지 않은 상태 전이는 서버 화이트리스트(`PROCESSING_TRANSITIONS`)와 DB `CHECK` 제약으로 거절합니다.*

#### (1) 문서 처리 상태 (`papers.processing_status`)
| 현재 상태 | 사건 | 다음 상태 | 비고 |
|---|---|---|---|
| (신규) | 수동 등록 또는 DOI/arXiv 가져오기 | `METADATA_ONLY` | PDF 없이는 절대 `READY` 불가(R5) |
| (신규) / `METADATA_ONLY` | PDF 업로드 시작 (1단계 DB 트랜잭션) | `UPLOADING` | 쿼터 행 잠금 및 예약 |
| `UPLOADING` | MinIO 저장 완료 + 2단계 커밋 | `PENDING` | `processing_jobs(QUEUED)` Outbox 기록 및 큐 등록 |
| `UPLOADING` | 업로드/커밋 실패 | 보상 삭제 또는 `FAILED` | MinIO 객체 삭제 및 쿼터 반환 |
| `PENDING` | 워커가 작업 획득 | `PROCESSING` | 소프트 삭제 여부 먼저 확인 |
| `PROCESSING` | MinIO `HeadObject` + SHA-256 + PDF.js 검증 성공 | `READY` | `pdf_verified = TRUE` 동시 설정 |
| `PROCESSING` | 파싱·무결성 오류 또는 재시도 한도 초과 | `FAILED` | 오류 사유 저장 |
| `FAILED` | 사용자 재시도 요청 (`POST /retry`) | `PENDING` | 작업 재등록 |
| `READY` | 새 PDF 버전(`v2+`) 업로드 | `UPLOADING` | 기존 버전은 `paper_versions`에 보존 |

#### (2) 읽기 상태 (`reading_progress.status`)
| 현재 상태 | 사건 | 다음 상태 | 부가 동작 |
|---|---|---|---|
| `UNREAD` | PDF 열람 / 2페이지 이상 이동 / 수동 변경 | `READING` | `last_read_at` 갱신, `reading_history` 기록 |
| `UNREAD` / `READING` | 마지막 페이지 도달 / 수동 완독 처리 | `COMPLETED` | `progress_percent = 100`, `completed_at` 기록 |
| `COMPLETED` / `READING` | 재독 또는 초기화 | `READING` / `UNREAD` | `reading_history`에 전이 이력 기록 |

### 행동과 실행 주체 및 허용 조건
| 행동 | 실행 주체 | 허용 조건 | 거절 시 `code` |
|---|---|---|---|
| PDF 업로드 | 로그인 사용자 | 유효 PDF(`%PDF-`, `%%EOF`), 50MB 이하, 쿼터 이내, 동일 사용자 내 중복 없음 | `INVALID_PDF`, `FILE_TOO_LARGE`, `QUOTA_EXCEEDED`, `DUPLICATE_PAPER` |
| 메타데이터 / 연구 노트 수정 | 소유자 | 대상 존재, `owner_id` 일치, 요청 `version`이 DB 현재 `version`과 일치 | `FORBIDDEN`, `VERSION_CONFLICT`, `DUPLICATE_PAPER` |
| 컬렉션 상위 변경 | 소유자 | 대상·부모 모두 본인 소유, 자기 자신 또는 하위 컬렉션이 아님 | `FORBIDDEN`, `COLLECTION_CYCLE` |
| 실패 작업 재시도 | 소유자 | `processing_status === 'FAILED'` | `FORBIDDEN`, `INVALID_STATE_TRANSITION` |
| 소프트 삭제 / 복원 | 소유자 | 삭제 시 활성 논문, 복원 시 휴지통 논문이며 활성 논문과 R1 중복 없음 | `INVALID_STATE_TRANSITION`, `DUPLICATE_PAPER` |
| PDF 열람·다운로드 | 소유자 | `owner_id` 일치, 첨부 버전 및 MinIO 객체 존재 | `FORBIDDEN`, `NOT_FOUND` |
| AI 요약 생성 | 소유자 | `owner_id` 일치, 휴지통이 아닌 논문, 추출된 본문 또는 초록 존재, 일일 한도(20회 / 30만 토큰) 이내 | `FORBIDDEN`, `NOT_FOUND`, `VALIDATION`. 한도 초과 시 거절 대신 원문 추출 개요와 안내 표시 |
| 정합성 조정·감사 로그 | 관리자 (`ADMIN`) | `role === 'ADMIN'` | `FORBIDDEN` |

### 데이터 모델 (ERD — 19개 테이블)

![도식 3. ResearchHub 데이터 모델 ERD](./diagrams/erd.svg)
*도식 3. 실선은 필수 외래 키, 점선은 선택 외래 키입니다. 논문을 영구 삭제하면 요약은 함께 삭제되고 사용 기록의 `paper_id`는 `NULL`로 바뀝니다.*

| 테이블 | 주요 칼럼 | 핵심 제약 및 인덱스 |
|---|---|---|
| `users` | `id, email, password_hash, name, role, preferred_language` | `email UNIQUE`, `role IN ('USER','ADMIN')` |
| `storage_quotas` | `user_id(PK), quota_bytes, used_bytes` | `CHECK (used_bytes >= 0 AND used_bytes <= quota_bytes)` |
| `papers` | `id, owner_id, title, abstract, publication_year, venue, doi, arxiv_id, keywords, processing_status, pdf_verified, current_version_id, file_sha256, full_text, search_vector, version, deleted_at` | 소유자별 활성 논문에 DOI·arXiv ID·SHA-256 부분 `UNIQUE` 적용. `READY`는 현재 버전과 PDF 검증 필수. 전문 검색은 `GIN (search_vector)` 사용 |
| `papers` 학술 지표 | `openalex_id, citation_count, venue_if_2yr, venue_rank, metrics_source, metrics_updated_at` | OpenAlex 논문 ID, 논문 인용 수, 게재지 2년 평균 피인용 수, 내부 등급(`A*/A/B/C`), 지표 출처와 갱신 시각. 미확인 값은 `NULL` |
| `authors`, `paper_authors` | `id, name, normalized_name` / `paper_id, author_id, position` | 저자 정규화 및 저자 순서 보존 |
| `paper_files` | `id, owner_id, storage_key, original_filename, size_bytes, sha256, page_count, storage_verified, upload_state` | `storage_key UNIQUE`, 물리 파일과 DB 추적 분리 |
| `paper_versions` | `id, paper_id, version_number, file_id, status, change_note, extracted_text, extracted_meta` | `UNIQUE (paper_id, version_number)` |
| `collections`, `collection_papers` | `id, owner_id, parent_id, name, color` / `collection_id, paper_id` | `CHECK (parent_id <> id)`, 루트/하위별 부분 유일 이름 |
| `tags`, `paper_tags` | `id, owner_id, name, normalized_name` / `paper_id, tag_id` | `UNIQUE (owner_id, normalized_name)` |
| `reading_progress`, `reading_history` | `paper_id, status, current_page, total_pages, progress_percent, last_read_at` | `progress_percent BETWEEN 0 AND 100`, 시계열 이력 보관 |
| `research_notes` | `id, paper_id, title, content_markdown, 8개 구조화 필드, version` | `version` 기반 낙관적 잠금(R6) |
| `paper_relations` | `id, owner_id, source_paper_id, target_paper_id, relation_type, reason` | `CHECK (source <> target)`, `UNIQUE (owner, source, target)` |
| `processing_jobs` | `id, paper_id, paper_version_id, idempotency_key, bull_job_id, status, attempts` | `idempotency_key UNIQUE` (R7 + Transactional Outbox) |
| `paper_summaries` | `id, paper_id, paper_version_id, owner_id, language, content_hash, overview, sections, outlook, model, input_tokens, output_tokens, truncated` | `UNIQUE (paper_id, language, content_hash)`(본문이 바뀌면 새 요약), `language IN ('ko','en','vi')`, 논문 영구 삭제 시 `CASCADE` |
| `llm_usage_logs` | `id, user_id, paper_id, model, status, input_tokens, output_tokens, error_code, created_at` | 사용자별 일일 호출·토큰 한도 계산, 실패 원인 기록 |
| `audit_logs` | `id, actor_id, action, target_type, target_id, before_state, after_state, reason` | `actor_id ON DELETE SET NULL` |

### 주요 REST API
전체 OpenAPI 3.0 명세는 `/api-docs`(Swagger UI) 및 [`docs/api.md`](./api.md)에서 확인할 수 있습니다.

| Method | Path | 권한 | 설명 |
|---|---|---|---|
| `GET` | `/api/health` | 공개 | PostgreSQL, Redis, MinIO 연결 상태 확인 |
| `POST` | `/api/auth/signup`, `/api/auth/login` | 공개 | 회원가입(bcrypt + 쿼터 초기화), JWT 발급 |
| `GET`, `PATCH` | `/api/auth/me` | 인증 | 내 프로필·언어·실시간 스토리지 쿼터 조회 및 수정 |
| `GET` | `/api/papers` | 소유자 | FTS 검색(`search`), 필터(`year, venue, venueRank, collectionId, tagId, readingStatus, favorite`), 정렬(`newest, citations_desc, impact_desc, rank_desc` 등)·페이지네이션(R9 소프트 삭제 제외) |
| `POST` | `/api/papers/upload` | 소유자 | 단일/다중 PDF 업로드 (`multipart/form-data`, R1·R3·R4·R5) |
| `POST` | `/api/papers/import`, `/api/papers` | 소유자 | DOI(Crossref) / arXiv 메타데이터 가져오기 및 수동 등록(`METADATA_ONLY`) |
| `GET`, `PATCH` | `/api/papers/:id` | 소유자 | 논문 상세 조회, 메타데이터 수정(R6 `version` 낙관적 잠금 필수) |
| `POST` | `/api/papers/:id/versions` | 소유자 | 기존 논문의 새 PDF 버전(`v2+`) 업로드(R10 단조 증가) |
| `POST` | `/api/papers/:id/retry` | 소유자 | `FAILED` 상태 작업 재시도(`FAILED → PENDING`, R10) |
| `POST` | `/api/papers/:id/enrich` | 소유자 | OpenAlex 인용 지표 재조회 및 내부 규칙에 따른 게재지 등급 갱신(R2) |
| `GET` | `/api/papers/:id/pdf`, `/download` | 소유자 | PDF.js 인라인 스트림 및 다운로드(R2 소유권 검증) |
| `GET`, `POST` | `/api/papers/:id/summary`, `/summary/stream` | 소유자 | 저장된 AI 요약 조회(AI 호출 없음), 요약 생성 및 SSE 실시간 전송 |
| `DELETE` | `/api/papers/:id` | 소유자 | 소프트 삭제(휴지통 이동, 진행 중 작업 `CANCELED`) |
| `GET`, `POST`, `DELETE` | `/api/papers/trash`, `/:id/restore`, `/:id/permanent` | 소유자 | 휴지통 목록, 복원(R1 재검증), 영구 삭제(쿼터 회수 + MinIO 삭제) |
| `PUT`, `GET` | `/api/papers/:id/reading`, `/api/reading/history` | 소유자 | 읽기 상태·페이지·진행률 갱신 및 읽기 이력 조회 |
| `GET`, `POST`, `PATCH`, `DELETE` | `/api/papers/:id/notes`, `/api/notes/:id` | 소유자 | 구조화 + Markdown 연구 노트 CRUD(R6 `version` 낙관적 잠금) |
| `GET`, `POST`, `PATCH`, `DELETE` | `/api/collections`, `/api/collections/:id` | 소유자 | 계층 컬렉션 트리 조회·생성·이동(R8 순환/교착 방지)·삭제 |
| `GET`, `POST`, `DELETE` | `/api/tags`, `/api/papers/:id/tags`, `/api/papers/:id/relations` | 소유자 | 태그 관리 및 연관 논문 연결(`CITES, EXTENDS, ...`) |
| `GET`, `POST` | `/api/papers/:id/citation`, `/api/citations/export` | 소유자 | 단일 및 다중 BibTeX / RIS 인용 내보내기 |
| `GET` | `/api/dashboard` | 소유자 | 통계 KPI, 스토리지 사용률, 컬렉션 분포, 14일 읽기 활동 |
| `GET`, `POST` | `/api/admin/overview`, `/audit-logs`, `/reconcile` | 관리자 | 시스템 현황, 감사 로그, Outbox/스토리지 정합성 조정 실행 |

### 통일된 실패 응답 규격
모든 오류 응답은 `{ "code": "...", "message": "...", "details": ... }` 한 가지 형식으로 통일했습니다.
- **400**: `VALIDATION`, `INVALID_PDF` / **401**: `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS`
- **403**: `FORBIDDEN` / **404**: `NOT_FOUND` / **413**: `FILE_TOO_LARGE` / **429**: `RATE_LIMITED` / **502**: `EXTERNAL_LOOKUP_FAILED` / **500**: `INTERNAL`
- **409**: `DUPLICATE_EMAIL`, `DUPLICATE_PAPER`, `QUOTA_EXCEEDED`, `VERSION_CONFLICT`, `INVALID_STATE_TRANSITION`, `COLLECTION_CYCLE`, `DUPLICATE_COLLECTION`, `DUPLICATE_TAG`, `DUPLICATE_RELATION`

---

## 03. 구현과 설계 결정

### 업무 규칙 R1~R10 구현 및 방어 전략
| 규칙 | 내용 | 구현 및 데이터베이스 최종 방어 | 검증 테스트 |
|---|---|---|---|
| **R1** | 사용자 라이브러리 내 논문 중복 금지 | DOI·arXiv(버전 접미사 제거)·SHA-256 정규화 + 활성 논문 부분 `UNIQUE` 인덱스 (`23505 → 409 DUPLICATE_PAPER`). 사용자 간에는 독립 허용. | `U2, T3, C1, E2E-5` |
| **R2** | 본인 소유 자료만 접근·수정 | 모든 서비스 함수가 `owner_id === actor.id` 검사. 타인 접근 시 `403 FORBIDDEN`. 관리자 API는 `requireAdmin` 검사. | `T2` |
| **R3** | 스토리지 쿼터 초과 금지 | `storage_quotas` 행을 `SELECT ... FOR UPDATE`로 잠근 뒤 잔여 용량 검사 및 예약 + DB `CHECK (used_bytes <= quota_bytes)`. | `C2, T9` |
| **R4** | 유효 PDF 및 크기 제한 | Multer 크기 제한(`50MB`) + `%PDF-`/`%%EOF` 동기 검증 + 워커 `pdfjs-dist`(`isEvalSupported: false`) 구조 파싱. | `U1, T4` |
| **R5** | 파일 저장 검증 없이 `READY` 금지 | DB `CHECK` 제약(`chk_papers_ready_requires_verified_pdf`) + 워커 MinIO `HeadObject` 및 SHA-256 재검증 후 `READY` 승격. | `T5, T6` |
| **R6** | 동시 수정 시 조용한 덮어쓰기 금지 | `papers`, `research_notes`에 `WHERE id=$1 AND owner_id=$2 AND version=$3` 낙관적 잠금. 0행 갱신 시 `409 VERSION_CONFLICT`와 최신 서버 버전 반환. | `T7, C3, E2E-6` |
| **R7** | 백그라운드 재실행 시 중복 결과 금지 | `processing_jobs.idempotency_key` 유일 제약 + BullMQ 결정적 `jobId` + `version.status === 'READY'` 시 즉시 `SKIP` 가드. | `C6` |
| **R8** | 계층 컬렉션 순환 금지 | `CHECK (parent_id <> id)` + 해당 사용자 전체 컬렉션을 `ORDER BY id ASC FOR UPDATE`로 잠근 뒤 `WITH RECURSIVE` 조상 검사. | `T8, C7, E2E-7` |
| **R9** | 소프트 삭제 논문의 일반 검색 제외 | 목록·FTS·대시보드·컬렉션 집계 및 워커 커밋 직전 `deleted_at IS NULL` 강제. | `T9, C4, E2E-8` |
| **R10** | 상태 전이 및 버전 규칙 준수 | `PROCESSING_TRANSITIONS` 화이트리스트 검증 + `papers FOR UPDATE` 잠금 안에서 단조 증가 `version_number` 할당. | `U3, T10` |

### 핵심 동시성 제어 및 분산 정합성 설계 (PostgreSQL ↔ MinIO ↔ Redis)
PostgreSQL, MinIO, Redis는 하나의 분산 트랜잭션을 공유하지 않습니다. 따라서 시스템 간 원자성을 가정하거나 과장하지 않고, 경계별로 명확한 **Two-Phase State + 보상(Compensation) + Transactional Outbox Relay + 사후 정합성 조정(Reconciliation)** 전략을 적용했습니다.

#### 1) PDF 업로드 및 MinIO 실패 보상 (`paperService.js`)
1. **동기 검증**: 파일 크기 및 PDF 헤더/EOF 검증(R4) → SHA-256 계산.
2. **1단계 DB 트랜잭션 (PostgreSQL 내부 원자성)**: `storage_quotas` 행을 `FOR UPDATE`로 잠가 쿼터 검사 및 선점(R3) → `papers`(`UPLOADING`, `pdf_verified=FALSE`), `paper_files`(`RESERVED`), `paper_versions`(`UPLOADING`) 삽입. 이 단계에서 동시 중복 업로드(R1)와 쿼터 초과(R3)가 차단되므로 탈락 요청은 MinIO에 파일조차 쓰지 않습니다.
3. **MinIO 업로드**: DB 트랜잭션 바깥에서 `PutObject` 수행.
4. **2단계 DB 트랜잭션 (Outbox 기록 포함)**: `paper_files.upload_state='STORED'`, `papers.processing_status='PENDING'`, `processing_jobs(status='QUEUED', idempotency_key)`를 하나의 PostgreSQL 트랜잭션으로 커밋합니다.
5. **보상(Compensation)**: 3~4단계 실패 시 즉시 MinIO 객체 삭제, 임시 `UPLOADING` 논문 제거, 선점 쿼터 반환을 수행합니다(`C5a` 검증).
6. **사후 정합성 조정(Reconciliation)**: 프로세스 강제 종료 등으로 보상조차 실행되지 못한 고아 객체는 `reconcileStorageAndJobs()`가 만료 `RESERVED` 행과 미참조 MinIO 객체를 정리하고 `storage_quotas.used_bytes`를 DB 기준으로 재계산합니다(`C5b` 검증).

#### 2) DB `PENDING` 커밋 직후 Redis 큐 등록 실패 복구 — Transactional Outbox Relay (`workerService.js`, `C8`)
2단계 DB 트랜잭션에서 `papers.processing_status = 'PENDING'`과 `processing_jobs(status = 'QUEUED')`가 커밋된 직후, **Redis로 BullMQ 작업을 넣기 전에 API 프로세스가 비정상 종료되거나 Redis 연결이 일시 끊어지면** 논문이 영구히 `PENDING` 상태에 고착될 위험이 있습니다.
- **해결**: `processing_jobs` 테이블을 **Transactional Outbox**로 활용합니다. 백그라운드 워커(`worker.js`)의 `relayPendingOutboxJobs()` 루프(30초 주기)와 `reconcileStorageAndJobs()`가 DB에서 활성 상태이면서 `status = 'QUEUED'` 및 `processing_status = 'PENDING'`인 작업을 조회하고, Redis BullMQ에 해당 `idempotency_key` 작업이 없으면 자동으로 재등록합니다.
- **검증 (`C8`)**: `FAULT_INJECT=FAIL_BEFORE_REDIS_ENQUEUE`로 DB `PENDING` 커밋 직후 강제 실패를 주입해 Redis에 작업이 없는 상태를 재현한 뒤, Outbox Relay 실행으로 작업이 Redis에 복구되어 워커가 최종 `READY`까지 완료함을 확인했습니다.

#### 3) 워커 처리 중 소프트 삭제 대응 (`C4`) & 컬렉션 동시 이동 교착 방지 (`C7`)
- **시나리오 #4 (`C4`)**: 워커가 PDF 텍스트 추출(Phase 2)을 마친 뒤 커밋(Phase 3)하기 직전에 다시 `papers` 행을 `FOR UPDATE`로 잠그고 `deleted_at`을 재확인합니다. 처리 도중 삭제되었다면 `READY`로 승격하지 않고 `CANCELED` 처리합니다.
- **시나리오 #7 (`C7`)**: `collectionService.js`는 해당 사용자의 모든 컬렉션 행을 항상 `ORDER BY id ASC FOR UPDATE` 고정 순서로 잠근 뒤 `WITH RECURSIVE` CTE로 조상을 검사하므로, `A→B`와 `B→A` 동시 요청이 교착 없이 직렬화되어 한쪽은 `409 COLLECTION_CYCLE`로 거절됩니다.

#### 4) AI 요약의 안정성과 신뢰성 (`summaryService.js`, `sectionParser.js`)
외부 AI는 느리거나, 실패하거나, 사실이 아닌 내용을 만들 수 있다고 가정하고 설계했습니다.

| 위험 | 대응 | 검증 |
|---|---|---|
| 같은 요약을 반복 생성해 비용 발생 | 논문·언어·본문 해시 단위로 DB에 저장, 동시 요청은 하나로 합침 | `T12` |
| 사용량 폭증 | 사용자별 일일 20회·30만 토큰 한도, `429` 발생 시 일정 시간 호출 중단 | `T12` |
| AI 서버 과부하(`503`)·연결 끊김 | 1회 재시도 후 예비 모델로 전환, 모두 실패하면 원문 추출 개요와 안내 표시 | `T12, T13` |
| 출력이 길이 제한에서 잘림 | 완성된 섹션만 살리고 잘렸음을 표시 | `T13` |
| AI가 없는 한계점·향후 연구를 만들어 냄 | 항목마다 원문 인용문을 요구하고, 서버가 논문 본문과 대조해 없는 인용은 제외. "논문에 없음"과 "확인 불가"를 구분해 표시 | `U13, T13` |
| 사용자가 진행 상태를 모름 | 완료 섹션 수와 경과 시간 표시 | 브라우저 확인 |
| 전송 중 네트워크가 끊겨 완성된 요약을 받지 못함 | 15초간 신호가 없으면 저장된 요약을 다시 불러오거나 진행 중인 생성에 다시 연결. 추가 AI 호출 없음 | 브라우저 확인 |

### 기술 선택과 이유
| 선택 | 이유 |
|---|---|
| **PostgreSQL 16** | `SELECT FOR UPDATE` 행 잠금, 부분 유일 인덱스, `CHECK` 제약, `WITH RECURSIVE`, `tsvector` + GIN 전문 검색을 단일 DB 엔진에서 정합하게 지원합니다. |
| **워커 PDF 파서로 `pdfjs-dist`** | 프론트엔드 PDF 뷰어와 동일한 Mozilla 엔진을 Node.js 워커에서도 `isEvalSupported: false`로 실행하여, Python 이중 런타임·네이티브 컴파일 의존성을 없애고 Windows·Linux Docker 이식성을 확보했습니다. |
| **장애 주입 스위치 (`FAULT_INJECT`)** | `FAIL_AFTER_MINIO_UPLOAD`, `FAIL_AFTER_MINIO_NO_COMPENSATE`, `FAIL_BEFORE_REDIS_ENQUEUE`, `FAIL_WORKER_ONCE` 및 `WORKER_TEST_DELAY_MS`로 보상·Outbox 복구·재시도·정합성 조정이 실제 동작함을 테스트로 증명합니다. |
| **Gemini `3.5-flash-lite` + 예비 `3.1-flash-lite`** | 그림 11은 `3.1-flash-lite`로 ResNet 논문(12쪽)을 한국어로 요약한 사례입니다(관찰 1회). 화면상 9초 경과 시 2개 섹션이 완성됐습니다. 첫 응답과 전체 완료 시간은 확인할 수 없습니다. |
| **동일 출처 nginx 배포** | 화면과 `/api`, `/api-docs`를 하나의 출처로 묶어 배포 환경에서 CORS 오류나 `localhost` 하드코딩 문제를 원천 차단합니다. |

### 재사용 범위와 새로 만든 부분
| 구분 | 내용 |
|---|---|
| **수업에서 배운 개념 적용** | JWT 로그인과 접근 제어, 서버의 소유권 검사, 통일된 오류 응답, Swagger 문서, Docker 배포 |
| **기존 실습·과제 코드와의 관계** | 파일 단위로 복사한 코드는 없습니다. 이전 실습·과제 폴더와 코드를 줄 단위로 비교한 결과, 겹치는 줄은 `import` 문이나 `created_at` 칼럼 정의처럼 일반적인 구문이었습니다. |
| **새로 만든 부분** | 논문·버전·컬렉션·노트 데이터 모델, 업무 규칙 R1~R10, PDF 처리 워커와 Outbox 복구, PDF 뷰어, 학술 지표 보강, AI 요약 |
| **외부 라이브러리** | Express, Vue, BullMQ, PDF.js 등은 패키지로 사용했으며 목록은 각 `package.json`에 있습니다. |

### 정해 둔 정책 (Q1~Q7)
| 번호 | 모호했던 지점 | 결정한 정책 |
|---|---|---|
| **Q1** | DOI/arXiv로 메타데이터만 추가한 논문을 `READY`로 둘까? | **아니오.** PDF가 없는 논문은 `METADATA_ONLY` 상태로 유지하여, R5(`READY`는 검증된 저장 파일 필수)를 DB `CHECK` 제약 수준에서 예외 없이 지킵니다. |
| **Q2** | 서로 다른 사용자가 같은 논문(DOI/PDF)을 가질 수 있을까? | **예.** 개인 라이브러리 격리 원칙에 따라 R1 유일 제약은 `owner_id` 단위로 적용합니다. |
| **Q3** | 휴지통에 있는 논문과 같은 DOI/PDF를 새로 올릴 수 있을까? | **예.** 부분 유일 인덱스는 `deleted_at IS NULL`에만 적용합니다. 대신 동일 활성 논문이 있는 상태에서 휴지통 논문을 복원하려 하면 `409 DUPLICATE_PAPER`로 거절합니다. |
| **Q4** | 소프트 삭제와 영구 삭제 시 스토리지 쿼터는 어떻게 처리할까? | 소프트 삭제는 휴지통 복원을 보장하기 위해 파일과 쿼터를 유지합니다. **영구 삭제 시 MinIO 객체를 삭제하고 스토리지 쿼터를 회수하며, 처리 중 발생할 수 있는 불일치는 보상 및 사후 정합성 조정(Reconciliation)으로 해결합니다.** (DB 내 메타데이터 삭제와 쿼터 차감만 PostgreSQL 트랜잭션으로 커밋하고, 커밋 후 MinIO 객체 삭제 실패 시 Reconciler가 고아 객체를 정리합니다.) |
| **Q5** | 상위 컬렉션을 삭제하면 하위 컬렉션은? | 하위 컬렉션의 `parent_id`를 삭제된 컬렉션의 부모로 자동 승계해 계층 유실을 방지합니다. |
| **Q6** | Crossref/arXiv/PDF에서 일부 메타데이터가 비어 있으면? | 빈 값/`null` 그대로 저장하며 절대 임의 텍스트를 생성하지 않습니다. 사용자가 화면에서 직접 보완할 수 있습니다. |
| **Q7** | 호스트 포트 충돌 방지 (로컬 개발) | 로컬 머신의 기존 PostgreSQL(`5432`)과 충돌하지 않도록 `docker-compose.yml`의 호스트 포트를 기본 `5433`으로 매핑하고, 컨테이너 내부 통신은 표준 `5432`를 유지했습니다. |

<h3 style="break-before: page; margin-top: 0">개발 중 발견하고 해결한 실제 문제</h3>

1. **MinIO 공식 Docker Hub 이미지 배포 중단 문제**  
   `docker compose up` 실행 시 `minio/minio` 이미지가 `pull access denied` 오류를 반환했습니다. MinIO 커뮤니티 Docker Hub/Quay 이미지 배포 중단 정책을 확인하고, S3 완전 호환 공개 이미지(`pgsty/minio:latest`)로 교체하여 컨테이너 기동과 헬스 체크를 통과시켰습니다.
2. **Inspector 탭 바의 Flexbox 세로 축소 결함 (Playwright 브라우저 검증으로 발견)**  
   백엔드 자동 테스트는 모두 통과했으나, 실제 Chrome에서 Playwright E2E(`E2E-6`)를 실행하자 `.inspector-pane`(flex column) 아래 폼 영역이 길어지면서 `.tabs`가 세로로 압축되어 클릭이 가로채이는 UI 결함이 드러났습니다. `.inspector-pane > *`와 `.tabs`에 `flex-shrink: 0`을 추가해 해결했습니다.
3. **DB 초기화 후 Redis BullMQ `jobId` 잔존 충돌 문제**  
   `db:reset`으로 PostgreSQL 시퀀스를 초기화한 뒤 E2E를 재실행했을 때, 새 논문이 이전 실행과 동일한 `jobId`(`process-paper-7-v6`)를 부여받아 Redis 완료 이력 때문에 워커가 작업을 건너뛰는 현상을 발견했습니다. `resetDatabase()` 실행 시 Redis BullMQ 큐도 함께 초기화(`obliterate`)하도록 수정했습니다.
4. **DB `PENDING` 커밋과 Redis 큐 등록 사이의 장애 복구 보완**  
   설계 검토 과정에서 DB에 `PENDING`이 커밋된 직후 Redis 큐 등록 전 프로세스가 종료되면 작업이 고착될 수 있는 경계 조건을 확인하고, `processing_jobs` 테이블을 활용한 **Transactional Outbox Relay**(`relayPendingOutboxJobs`)와 장애 주입 테스트 `C8`을 구현해 해결했습니다.
5. **AI 요약 카드의 내용이 가려지는 문제**  
   배포 화면에서 요약의 각 섹션이 세로로 줄어들어 첫 줄만 보였습니다. DB에는 요약이 모두 저장되어 있어 화면 문제임을 확인했고, 카드에 `flex-shrink: 0`을 적용해 해결했습니다.
6. **PDF 줄바꿈이 사라져 목차를 찾지 못한 문제**  
   텍스트를 추출할 때 줄바꿈을 모두 공백으로 바꾸어 "1 Introduction" 같은 제목을 구분할 수 없었습니다. 줄바꿈을 보존하도록 고친 뒤 arXiv 논문 3편으로 확인했습니다.
7. **실제 인용문을 잘못 제외한 문제**  
   ResNet 논문에서 한 문장 중간에 표가 끼어들어, 실제로 있는 인용문이 검증에서 탈락했습니다. 표나 쪽 나눔으로 나뉜 문장은 허용하되 단어가 바뀐 인용은 계속 거절하도록 고치고 `U13`에 회귀 테스트를 추가했습니다.

---

## 04. 검증 결과

### 자동 테스트 (실제 PostgreSQL 16 + Redis 7 + MinIO 연동 — 34 / 34 PASS)
`backend` 폴더에서 `npm test`로 실행하며, 원본 출력은 [`docs/evidence/test-output.txt`](./evidence/test-output.txt)에 저장했습니다.

| 번호 | 검증 규칙 | 준비 상태 | 수행 동작 | 예상 결과 | 결과 |
|---|---|---|---|---|---|
| **U1** | R4 | 없음 | 유효 PDF, HTML, 잘린 PDF, 빈 버퍼 검사 | 유효 PDF만 통과, 나머지 거절 | **PASS** |
| **U2** | R1 | 없음 | DOI URL/접두사, arXiv `v1/v2` 정규화 | 표준 식별자로 통일 | **PASS** |
| **U3** | R10 | 없음 | 허용/비허용 처리·읽기 상태 전이 호출 | 허용만 통과, `UPLOADING→READY` 등 예외 | **PASS** |
| **U4** | 인용 | 샘플 논문 | BibTeX·RIS 생성 | 유효한 `@inproceedings`, `TY - JOUR` 생성 | **PASS** |
| **U5** | R4/워커 | 2쪽 PDF | `pdfjs-dist` 텍스트·메타 추출 및 UTF-8 파일명 복원 | `pageCount=2`, 본문·제목·저자·한글/베트남어 파일명 정상 복원 | **PASS** |
| **U6** | 학술 지표/CORE | 없음 | 학회·저널명, arXiv, 미등록 학회 분류 | 내부 규칙에 따라 `A*/A/B/C` 부여, 프리프린트·미확인 학회는 `null` | **PASS** |
| **U7** | 학술 지표/ID | PDF 본문 텍스트 | 본문 DOI·arXiv 정규식 추출 및 제목 유사도 가드 | DOI/arXiv 정규화 추출, 무관 제목 유사도 `< 0.3` 차단 | **PASS** |
| **U8** | AI 요약 | 머리글·표·참고문헌이 섞인 본문 | 본문 정리 | 반복 머리글·참고문헌 제거, 길이 제한 준수 | **PASS** |
| **U9** | AI 요약 | 정상·비정상 AI 응답 | JSON 해석, AI 없는 개요 생성 | 정상만 통과, 원문 섹션 추출 | **PASS** |
| **U10** | AI 요약 | 일부만 도착한 JSON | 실시간 해석 | 완성된 섹션만 표시 | **PASS** |
| **U11** | AI 요약 | 한국어 논문 본문 | "참 고 문 헌" 제거 | 참고문헌만 제거, 본문 유지 | **PASS** |
| **U12** | AI 요약 | 그림 라벨이 섞인 본문 | 목차 인식 | 그림 라벨 제외, 결론 유지 | **PASS** |
| **U13** | AI 신뢰성 | 실제 인용·거짓 인용 | 인용문을 원문과 대조 | 실제 인용만 통과, 단어를 바꾼 인용 거절 | **PASS** |
| **T1** | 인증 | 빈 DB | `/api/health`, 중복 가입, 오비밀번호, 프로필 수정 | `200`, `409 DUPLICATE_EMAIL`, `401`, `200` | **PASS** |
| **T2** | R2 | Alice/Bob/Admin | 비로그인, 타인 논문 조회/수정/삭제/노트, 일반 유저 관리자 API | `401`, 타인 전부 `403 FORBIDDEN`, Admin `200` | **PASS** |
| **T3** | R1 | Alice 논문 1건 | 동일 DOI/arXiv 재등록(Alice vs Bob) | Alice `409 DUPLICATE_PAPER`, Bob `201` | **PASS** |
| **T4** | R4 | 로그인 사용자 | HTML 내용을 `.pdf`로 위장 업로드 | `400 INVALID_PDF` | **PASS** |
| **T5** | R5/FTS | 워커 실행 중 | 2쪽 PDF 업로드 → 워커 처리 → 본문 단어 FTS 검색 → 타인 스트림 | `READY`, `pdfVerified=true`, FTS 일치, Bob `403` | **PASS** |
| **T6** | R5 | 메타 전용 논문 | DB 직접 SQL로 `READY` 강제 갱신 시도 | PostgreSQL `23514` CHECK 제약으로 차단 | **PASS** |
| **T7** | R6 | `v1` 논문·노트 | `v2` 수정 후 구버전 `v1`으로 재수정 시도 | 둘 다 `409 VERSION_CONFLICT` | **PASS** |
| **T8** | R8 | `A → B → C` | `A.parent = A`, `A.parent = C` 시도 | 둘 다 `409 COLLECTION_CYCLE` | **PASS** |
| **T9** | R9/R3 | `READY` 논문 | 소프트 삭제 → 검색 → 휴지통 → 복원 → 영구 삭제 | 검색 제외, 복원 성공, MinIO 삭제 및 쿼터 원복 | **PASS** |
| **T10** | R10 | `READY` v1 논문 | `READY` 재시도, v2 업로드, 읽기 이력, 인용, 대시보드 | `409`, `v2` 승격, 진행률 100%, 인용·대시보드 일치 | **PASS** |
| **T11** | 지표/R2 | 모의 OpenAlex 서버와 워커 | DOI 보강, `/enrich` 권한, 필터·정렬, `503` 주입 | 인용 수·게재지 2년 평균 피인용 수·`A*` 저장, Bob `403`, 필터·정렬 정상, 장애 시 `READY` | **PASS** |
| **T12** | AI 요약/R2 | 모의 Gemini 서버 | 생성·재조회·동시 요청, Bob 접근, `429`, 일일 한도 초과 | 캐시 재사용, 동시 요청 1회 호출, Bob `403`, 예비 모델 전환, 개요로 대체 | **PASS** |
| **T13** | AI 장애 | 모의 Gemini 서버 | 잘린 출력, 잘못된 API 키, 전송 중 끊김 | 완성된 섹션 보존, 인증 오류 안내, 재시도 성공 | **PASS** |
| **C1** | R1 (#1) | 빈 라이브러리 | 동일 PDF 2건 동시 업로드(`Promise.all`) | 1건 `201`, 1건 `409 DUPLICATE_PAPER`, DB 1건 | **PASS** |
| **C2** | R3 (#2) | 1.5배 잔여 쿼터 | 서로 다른 PDF 2건 동시 업로드 | `FOR UPDATE` 직렬화: 1건 `201`, 1건 `409 QUOTA_EXCEEDED` | **PASS** |
| **C3** | R6 (#3) | `v1` 연구 노트 | 두 기기에서 동시 `version=1` 수정 | 1건 `200(v2)`, 1건 `409 VERSION_CONFLICT` | **PASS** |
| **C4** | R9 (#4) | 워커 지연 450ms | PDF 처리 도중 소프트 삭제 | 워커가 `deleted_at` 감지 후 `CANCELED`, `READY` 거부 | **PASS** |
| **C5** | 정합성 (#5) | 장애 주입 | MinIO 저장 직후 강제 실패(보상) + 미보상 강제 실패 후 `reconcile` | 고아 객체 0건, 쿼터 원복, 재시도 성공 | **PASS** |
| **C6** | R7 (#6) | 1회 실패 주입 | 워커 1차 실패 → 2차 재시도 성공 → 3차 수동 재실행 | `attempts=2`로 `READY`, 3차 `SKIPPED`, 감사 로그 중복 0 | **PASS** |
| **C7** | R8 (#7) | 컬렉션 A, B | `A→B`와 `B→A` 동시 이동 요청 | 교착 없이 1건 `200`, 1건 `409 COLLECTION_CYCLE` | **PASS** |
| **C8** | Outbox 복구 | Redis 전 실패 주입 | DB `PENDING` 커밋 직후 강제 실패 → Redis 미등록 확인 → `reconcile` Outbox Relay 실행 | Outbox Relay가 Redis 재등록 → 워커가 `READY` 완료 | **PASS** |

```text
tests 35 | pass 35 | fail 0 | duration_ms 16367.2
```

실행 도구는 부하 테스트 파일도 1건으로 세므로 출력에는 35건으로 표시됩니다. AI 테스트(`T12`, `T13`)는 장애를 정확히 재현하기 위해 모의 Gemini 서버를 사용하고, 실제 AI 동작은 아래 화면 검증에서 따로 확인했습니다.

### 기본 부하 테스트 (`backend/test/load.test.js`)
실제 PostgreSQL + Redis + MinIO 환경에서 20개 동시 워커로 검색·정렬·대시보드·컬렉션·태그 API 200건을 실행한 결과([`docs/evidence/load-test-output.txt`](./evidence/load-test-output.txt)):
- **실패 건수 / 오류율**: `0건 / 0.00%`
- **처리량**: **`294.4 req/s`** (총 소요 `0.68s`)
- **응답 시간**: **`p50 = 59.1 ms`**, **`p95 = 154.1 ms`**, **`p99 = 175.5 ms`**

### 실제 브라우저 화면 검증 (Playwright + Chrome, 10 / 10 PASS)
재현 스크립트 `node tools/run-e2e.mjs`로 실제 Chrome 브라우저에서 전 과정을 실행하고 촬영했습니다([`docs/evidence/e2e-output.txt`](./evidence/e2e-output.txt)).

![(1) 로그인 화면](./evidence/01-auth-login.png)
**(1) 로그인 화면.** JWT 인증 진입 화면으로 한국어·영어·베트남어 전환을 지원합니다. 테스트 계정의 비밀번호는 화면과 저장소에 표시하지 않고 LMS에만 제출합니다.

![(2) 3단 학술 워크스페이스](./evidence/02-library-workspace.png)
**(2) 3단 학술 워크스페이스.** 좌측 계층 컬렉션·태그·스토리지 바, 중앙 검색·논문 목록, 우측 메타데이터·읽기·노트·버전·인용 인스펙터로 구성됩니다.

![(3) 개인 연구 대시보드](./evidence/03-dashboard.png)
**(3) 대시보드.** 전체 논문·읽기 상태별 통계, 스토리지 쿼터 사용률, 컬렉션별 분포, 14일 읽기 활동, 최근 추가/읽은 논문을 한눈에 확인합니다.

![(4) 브라우저 내장 PDF.js 뷰어](./evidence/04-pdf-viewer.png)
**(4) 브라우저 내장 PDF.js 뷰어와 AI 요약.** 왼쪽은 MinIO에서 스트리밍한 PDF 원문이며 페이지 이동 시 읽기 진행률을 자동 저장합니다. 오른쪽은 목차별 AI 요약입니다.

![(5) 중복 PDF 업로드 차단 R1](./evidence/05-duplicate-upload-r1.png)
**(5) 중복 논문 차단, 규칙 R1.** PDF 업로드 후 워커가 본문을 FTS 인덱싱하여 검색에 노출된 뒤, 같은 PDF를 다시 올리자 `[DUPLICATE_PAPER]` 오류와 함께 거절되었습니다.

![(6) 연구 노트 낙관적 잠금 충돌 R6](./evidence/06-note-conflict-r6.png)
**(6) 동시 편집 충돌 차단, 규칙 R6.** 다른 세션에서 같은 연구 노트를 먼저 저장한 뒤 구버전으로 저장을 시도하자 `409 VERSION_CONFLICT` 경고와 최신 버전 불러오기 버튼이 표시됩니다.

![(7) 계층 컬렉션 순환 차단 R8](./evidence/07-collection-cycle-r8.png)
**(7) 컬렉션 순환 차단, 규칙 R8.** 상위 컬렉션(`Systems Research`)을 하위 컬렉션(`Operating Systems`) 아래로 이동하려 하자 `[COLLECTION_CYCLE]`로 거절됩니다.

![(8) 소프트 삭제 및 휴지통 R9](./evidence/08-trash-soft-delete-r9.png)
**(8) 소프트 삭제 및 휴지통, 규칙 R9.** 논문을 삭제하면 일반 검색에서 즉시 사라지고 휴지통으로 이동하며, 복원 또는 영구 삭제(용량 회수)를 수행할 수 있습니다.

![(9) 다크 모드 및 BibTeX 인용 내보내기](./evidence/09-dark-mode-citations.png)
**(9) 다크 모드 및 인용 내보내기.** 다크 테마 전환과 BibTeX/RIS 인용 출력 및 원클릭 복사를 확인했습니다.

![(10) OpenAPI 3.0 Swagger UI](./evidence/10-swagger-api-docs.png)
**(10) OpenAPI 3.0 API 문서.** `/api-docs`에서 전체 엔드포인트 스키마와 오류 코드를 확인하고 직접 호출할 수 있습니다.

### 실제 AI 동작 확인
Gemini API로 논문 “Deep Residual Learning for Image Recognition”을 한국어로 요약했습니다.

<figure style="margin: 0; break-inside: avoid;"><img src="./evidence/11-ai-summary-progress.png" alt="ResNet 논문 한국어 요약 진행 화면" style="width: 94%"><figcaption><strong>(11) 요약 생성 중.</strong> 요약을 시작한 지 9초 후, 오른쪽에 두 개의 섹션이 표시됩니다.</figcaption></figure>


<figure style="margin: 0; break-inside: avoid;"><img src="./evidence/12-ai-limitations-future-work.png" alt="한계점과 향후 연구의 원문 인용" style="width: 94%"><figcaption><strong>(12) 한계점과 향후 연구.</strong> 각 항목 아래에 서버가 원문과 대조한 인용문을 함께 표시합니다.</figcaption></figure>


### 배포 환경 확인 (JCloud 외부 네트워크 검증)
JCloud Ubuntu 24.04 서버(`http://s.jedutools.io:23104`)에 7개 컨테이너 스택을 배포한 뒤, 서버 내부 `localhost`가 아니라 **외부 네트워크**에서 `node tools/verify-deploy.mjs http://s.jedutools.io:23104`로 다음 항목을 직접 확인했습니다(원본 로그: [`docs/evidence/deploy-verify-output.txt`](./evidence/deploy-verify-output.txt)). 검증용으로 업로드한 테스트 논문은 확인 직후 영구 삭제하여 배포 데이터를 깨끗하게 유지했습니다.

| 확인 항목 | 수행 동작 | 결과 |
|---|---|---|
| **화면·문서·헬스 체크** | 외부에서 `/`, `/api-docs/`, `/api/health` 호출 | 모두 `200 OK`, `{"db":true,"redis":true,"minio":true}` |
| **비밀정보 분리·포트 격리** | 서버에서 `openssl rand -hex`로 DB·MinIO·JWT 난수 키 생성(`chmod 600 .env`), DB/Redis/MinIO는 `127.0.0.1`만 바인딩 | 외부 노출 포트 `80`(nginx) 단일화 확인 |
| **인증 및 로그인** | 비로그인 `/api/papers`, Alice/Bob 계정 로그인 | 비로그인 `401 UNAUTHENTICATED`, 로그인 `200` + JWT 발급 |
| **업로드 → 워커 → FTS 흐름** | 외부에서 PDF 업로드 → BullMQ 워커 처리 → 본문 토큰 FTS 검색 | `201` → `READY`(`pdfVerified=true`) → FTS 검색 1건 일치 |
| **중복 요청 차단 (R1)** | 동일 PDF 재업로드 | `409 DUPLICATE_PAPER` |
| **소유권 권한 제어 (R2)** | Bob 토큰으로 Alice 논문 상세 및 `/pdf` 스트림 호출 | 둘 다 `403 FORBIDDEN` |
| **영구 삭제 및 정리** | 검증용 논문 영구 삭제 호출 | `200 OK` (MinIO 객체 삭제 및 쿼터 원복) |
| **재시작 후 자동 복구** | `systemctl is-enabled docker` 및 7개 컨테이너 `restart: unless-stopped` 설정 | `docker.service` = `enabled`, 7개 컨테이너 정상 가동 |

---

## 05. 기여와 자료 활용

- **진행 형태**: 개인 프로젝트로 요구사항 분석, 아키텍처·DB 설계, 백엔드/워커/프론트엔드 구현, 테스트 자동화 및 문서화 전 과정을 수행했습니다.
- **개발 보조 도구**: 설계 초안 작성, 코드 구현과 오류 수정, 테스트 작성, 서버 배포 및 보고서 수정 과정에서 Claude Code 등 AI 도구의 도움을 받았습니다.
- **직접 검증한 내용**: PostgreSQL 16, Redis 7, MinIO 환경에서 코드를 실행하고 Chrome에서 동작을 확인했습니다. 예를 들어 ResNet 논문에서 표 때문에 한 문장이 둘로 나뉘자 실제 인용문이 검증에서 제외됐습니다. 인용문 비교 로직을 수정한 뒤 `U13` 테스트로 원문과 일치하는 인용은 통과하고 단어가 바뀐 인용은 걸러지는지 확인했습니다.
- **서비스에서 사용하는 AI**: 논문 요약은 Google Gemini API가 생성합니다. 요약은 참고용이며 정확한 내용은 원문에서 확인해야 합니다.
- **참고 자료**: 웹서비스설계 강의자료 및 이전 과제(`report.pdf`), PostgreSQL 16 공식 문서(트랜잭션, `FOR UPDATE`, `tsvector`, `WITH RECURSIVE`), Express 5 / Vue 3 / BullMQ / PDF.js / Playwright 공식 문서, Crossref REST API, arXiv Atom API 및 Google Gemini API 문서.
- **학술 지표 출처**: [OpenAlex 논문 인용 수](https://help.openalex.org/data/works/citations/)와 [게재지 지표](https://help.openalex.org/data/sources/attributes/), [CORE 학회 등급표](https://portal.core.edu.au/conf-ranks/?by=all&search=&source=CORE2023). `venue_if_2yr`는 OpenAlex의 `2yr_mean_citedness`를 저장합니다. 게재지 등급은 `venueRanking.js`의 내부 분류 결과입니다.

---

## 06. 알려진 제한사항 및 향후 개선 방향

상세 내용은 [`docs/limitations.md`](./limitations.md)에 정리했습니다.

| 항목 | 현재 제한사항 | 향후 개선 방향 |
|---|---|---|
| **JWT 서버측 즉시 무효화** | 로그아웃 시 브라우저 토큰 삭제 및 감사 로그 기록 방식이며 서버 블랙리스트는 없음 | 단기 Access Token + Redis 기반 Refresh Token Rotation 도입 |
| **PostgreSQL ↔ MinIO ↔ Redis 비원자성** | 분산 2PC 트랜잭션 미지원 (보상 + Outbox Relay + 사후 정합성 조정으로 결과적 일관성 보장) | 프로세스 강제 종료 시 고아 객체·미등록 작업은 주기적 Relay(30초)/Reconciler(15분) 실행 시점까지 일시 잔존 |
| **스캔 이미지 PDF OCR** | 텍스트 레이어 추출만 지원 | Tesseract OCR 전용 BullMQ 워커 큐 추가 |
| **HTTPS(로컬/IP 배포)** | 도메인·인증서 없는 환경에서는 HTTP 제공 | JCloud 도메인 연결 시 nginx + Let's Encrypt TLS 적용 |
| **AI 요약의 정확성** | 인용문이 원문에 있는지는 확인하지만, AI의 해석이 맞는지까지 보장하지는 못함. 특히 한계점은 실행할 때마다 선택이 조금 다를 수 있음 | 사용자가 항목을 수정하거나 신고하는 기능 추가 |
| **외부 AI 의존** | Gemini 부하에 따라 요약이 지연될 수 있으며, 본문이 12만 자를 넘으면 중간 일부를 생략하고 화면에 표시 | 긴 논문 분할 요약, 요약 작업의 백그라운드 큐 처리 |
| **개인정보와 미공개 논문** | 새 요약을 생성할 때 서버가 제목·저자·게재지·연도·초록과 추출한 본문을 Gemini API로 전송합니다. 저자 정보나 미공개 연구 내용이 외부에 전달될 수 있습니다. | 전송 전에 대상 항목을 알리고 동의를 받도록 개선합니다. 민감한 문서는 외부 전송 없이 원문에서 목차만 추출하는 옵션을 추가합니다. |
| **시맨틱 검색·인용 그래프** | 미구현 | `pgvector` 시맨틱 검색, 인용 그래프 시각화 |

---

## 07. 실행과 재현

### 1) 로컬 개발 실행
```bash
docker compose up -d --wait postgres redis minio
cp backend/.env.example backend/.env    # JWT_SECRET을 32자 이상 난수로 설정
                                        # AI 요약 사용 시 GEMINI_API_KEY 입력
cd backend && npm install && npm run db:reset
npm start                               # API: http://127.0.0.1:8000, 문서: /api-docs
# 새 터미널:
cd backend && npm run worker            # BullMQ 백그라운드 워커 + Outbox Relay
# 새 터미널:
cd frontend && npm install && npm run dev   # http://localhost:5173
```

### 2) 전체 자동 검증 재현
```bash
# 단위(13) + 통합(13) + 동시성/장애 주입/Outbox(8) = 34건
# 주의: 테스트는 backend/.env의 DB와 버킷을 초기화하므로 별도 DB에서 실행
cd backend && npm test

# 기본 부하 테스트 (200 req, concurrency 20)
cd backend && npm run test:load

# 실제 Chrome Playwright E2E + 스크린샷 10장 생성
cd tools && npm install
node run-e2e.mjs
```

### 3) Docker Compose 전체 배포 (JCloud 포함)
```bash
cp .env.example .env    # POSTGRES_PASSWORD, MINIO_ROOT_PASSWORD, JWT_SECRET을 난수로 변경
docker compose up -d --build
docker compose exec backend npm run db:migrate
curl http://127.0.0.1:8080/api/health
```
자세한 JCloud Ubuntu 24.04 배포 절차는 [`docs/deployment.md`](./deployment.md)에 명령 단위로 정리했습니다.
