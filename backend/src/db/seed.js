import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { pool, withTransaction } from './pool.js';
import { env } from '../config/env.js';
import { buildSamplePdfBuffer } from '../utils/samplePdf.js';
import { computeSha256, normalizeDoi, normalizeArxivId } from '../utils/normalizers.js';
import { classifyVenueRank } from '../utils/venueRanking.js';
import { uploadPdfObject, ensureBucket } from '../services/storageService.js';
import { syncPaperAuthors } from '../services/paperService.js';

// No default password is kept in the repository. Without the variable, a random one is
// generated and printed once (it applies only to accounts created by this seed run).
function resolveSeedPassword(variable, account) {
  if (process.env[variable]) return process.env[variable];
  const generated = crypto.randomBytes(9).toString('base64url');
  console.log(`[seed] ${variable} is not set. Generated password for new ${account}: ${generated}`);
  return generated;
}

export async function seedDatabase() {
  const userPassword = resolveSeedPassword('SEED_USER_PASSWORD', 'alice/bob@researchhub.dev');
  const adminPassword = resolveSeedPassword('SEED_ADMIN_PASSWORD', 'admin@researchhub.dev');
  const userHash = await bcrypt.hash(userPassword, 10);
  const adminHash = await bcrypt.hash(adminPassword, 10);

  let minioAvailable = true;
  try {
    await ensureBucket();
  } catch (err) {
    minioAvailable = false;
    console.warn('[seed] MinIO not reachable, seeding metadata-only state:', err.message);
  }

  const samplePapers = [
    {
      title: 'Efficient Memory Management for Large Language Model Serving with PagedAttention',
      authors: ['Woosuk Kwon', 'Zhuohan Li', 'Siyuan Zhuang', 'Ying Sheng', 'Ion Stoica'],
      abstract:
        'High throughput serving of large language models requires batching sufficiently many requests at a time. Existing systems struggle because KV cache memory grows dynamically and causes severe internal and external fragmentation. Inspired by virtual memory and paging in operating systems, we propose PagedAttention and build vLLM.',
      publicationYear: 2023,
      venue: 'SOSP 2023',
      citationCount: 2850,
      venueIf2yr: 8.4,
      doi: '10.1145/3600006.3613165',
      arxivId: '2309.06180',
      keywords: ['LLM Serving', 'PagedAttention', 'KV Cache', 'Virtual Memory', 'vLLM'],
      sourceUrl: 'https://arxiv.org/abs/2309.06180',
      collections: ['LLM Serving', 'Operating Systems'],
      tags: ['KV-Cache', 'Systems', 'Must-Read'],
      readingStatus: 'COMPLETED',
      currentPage: 3,
      progressPercent: 100,
      isFavorite: true,
      pages: [
        '1. Introduction\nLarge Language Models (LLMs) have transformed interactive AI workloads, but serving them efficiently requires high GPU utilization under strict latency SLOs. The key-value (KV) cache dominates GPU memory consumption during autoregressive decoding.',
        '2. PagedAttention Mechanism\nPagedAttention partitions each sequence KV cache into fixed-size KV blocks that can reside in non-contiguous physical GPU memory. Logical-to-physical block tables eliminate external fragmentation and enable copy-on-write prefix sharing.',
        '3. Evaluation & Takeaways\nAcross OPT and LLaMA models, vLLM improves throughput by 2-4x compared to FasterTransformer and Orca without sacrificing accuracy. Memory waste drops below 4 percent.',
      ],
      note: {
        title: 'vLLM Core Analysis',
        researchProblem: 'KV cache fragmentation limits batch size and throughput in LLM inference servers.',
        motivation: 'Existing systems pre-allocate contiguous memory up to max sequence length, wasting 60-80% of KV cache memory.',
        proposedMethod: 'PagedAttention partitions KV caches into fixed blocks managed through a virtual-memory style block table.',
        contributions: 'Near-zero KV cache waste, flexible memory sharing for parallel sampling/beam search, 2-4x higher serving throughput.',
        experimentalResults: 'Evaluated on A100 GPUs with ShareGPT and Alpaca traces; outperforms Orca by up to 4x at identical tail latency.',
        limitations: 'Small kernel overhead from non-contiguous block lookups; scheduling still sensitive to long prefill stalls.',
        futureWork: 'Chunked prefill, disaggregated prefill/decode serving, and multi-node KV cache offloading.',
        researchIdeas: 'Combine PagedAttention block tables with tier-aware context eviction for long-running agent sessions.',
        contentMarkdown: '## Key Takeaway\nVirtual memory paging transfers cleanly to **LLM KV cache management**.\n\n- Logical blocks map to physical GPU blocks\n- Copy-on-write enables zero-copy beam search and shared system prompts',
      },
    },
    {
      title: 'Orca: A Distributed Serving System for Transformer-Based Generative Models',
      authors: ['Gyeong-In Yu', 'Joo Seong Jeong', 'Geon-Woo Kim', 'Soojeong Kim', 'Byung-Gon Chun'],
      abstract:
        'Generative language models execute iteratively to produce one token at a time. Request-level batching wastes compute when sequences finish at different lengths. Orca introduces iteration-level scheduling and selective batching to dramatically boost serving throughput.',
      publicationYear: 2022,
      venue: 'OSDI 2022',
      citationCount: 1620,
      venueIf2yr: 7.9,
      doi: '10.5555/3567700.3567736',
      arxivId: null,
      keywords: ['LLM Serving', 'Continuous Batching', 'Iteration-Level Scheduling', 'Transformers'],
      sourceUrl: 'https://www.usenix.org/conference/osdi22/presentation/yu',
      collections: ['LLM Serving', 'Cloud Computing'],
      tags: ['Scheduling', 'Systems'],
      readingStatus: 'READING',
      currentPage: 2,
      progressPercent: 67,
      isFavorite: true,
      pages: [
        '1. Motivation\nTraditional inference servers wait for every request in a batch to complete before returning results or admitting new requests, leaving GPU tensor cores underutilized.',
        '2. Iteration-Level Scheduling\nOrca schedules execution at the granularity of a single Transformer iteration. Finished sequences leave immediately and newly arrived requests join the active batch on the next step.',
        '3. Selective Batching\nLinear projections are batched across tokens regardless of sequence length, while attention operations handle variable context lengths individually.',
      ],
      note: {
        title: 'Continuous Batching Notes',
        researchProblem: 'Request-level batching suffers from straggler sequences and padding waste.',
        motivation: 'Autoregressive generation lengths vary wildly across prompts.',
        proposedMethod: 'Iteration-level scheduling paired with selective batching for non-attention layers.',
        contributions: 'Foundational continuous batching architecture adopted across modern LLM serving engines.',
        experimentalResults: 'Up to 36.9x throughput improvement over FasterTransformer at the same latency budget.',
        limitations: 'Assumes contiguous KV cache allocation per request, later improved by PagedAttention.',
        futureWork: 'Memory-aware preemption and priority scheduling for multi-tenant clusters.',
        researchIdeas: 'Compare iteration-level scheduling overhead with speculative decoding verification batches.',
        contentMarkdown: 'Foundational paper behind continuous batching in modern inference stacks.',
      },
    },
    {
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit', 'Llion Jones'],
      abstract:
        'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks. We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely.',
      publicationYear: 2017,
      venue: 'NeurIPS 2017',
      citationCount: 145000,
      venueIf2yr: 18.6,
      doi: '10.48550/arXiv.1706.03762',
      arxivId: '1706.03762',
      keywords: ['Transformer', 'Self-Attention', 'Sequence Modeling', 'Deep Learning'],
      sourceUrl: 'https://arxiv.org/abs/1706.03762',
      collections: ['Context Management'],
      tags: ['Foundational', 'Attention'],
      readingStatus: 'COMPLETED',
      currentPage: 2,
      progressPercent: 100,
      isFavorite: false,
      pages: [
        '1. Scaled Dot-Product Attention\nMulti-head self-attention computes pairwise token interactions in parallel, allowing constant path length between distant sequence positions.',
        '2. Architecture & Complexity\nSelf-attention exhibits O(n^2 d) complexity with respect to sequence length n, motivating later work on long-context memory management and hardware-aware kernels.',
      ],
    },
    {
      title: 'MemGPT: Towards LLMs as Operating Systems',
      authors: ['Charles Packer', 'Sarah Wooders', 'Kevin Lin', 'Vivian Fang', 'Ion Stoica'],
      abstract:
        'Large language models have revolutionized AI, but remain constrained by limited context windows. Inspired by hierarchical memory systems in traditional operating systems, MemGPT introduces virtual context management to provide the illusion of extended context.',
      publicationYear: 2023,
      venue: 'arXiv preprint',
      citationCount: 940,
      venueIf2yr: null,
      doi: null,
      arxivId: '2310.08560',
      keywords: ['Agent Harness', 'Context Management', 'Virtual Context', 'Memory Hierarchy'],
      sourceUrl: 'https://arxiv.org/abs/2310.08560',
      collections: ['Agent Harness', 'Context Management', 'Operating Systems'],
      tags: ['Agent', 'Memory', 'Must-Read'],
      readingStatus: 'READING',
      currentPage: 1,
      progressPercent: 50,
      isFavorite: true,
      pages: [
        '1. Virtual Context Management\nMemGPT separates fast in-context main memory from external archival and recall storage, exposing explicit memory paging functions to the LLM agent.',
        '2. Control Flow & Interrupts\nFunction calls allow the agent to page relevant facts in and out of its active prompt window while maintaining coherence across multi-session conversations.',
      ],
    },
    {
      title: 'FlashAttention-2: Faster Attention with Better Parallelism and Work Partitioning',
      authors: ['Tri Dao'],
      abstract:
        'Scaling Transformers to longer sequence lengths has been a major problem over the last several years. FlashAttention-2 improves IO-aware exact attention with better work partitioning across GPU warps and sequence-length parallelism.',
      publicationYear: 2023,
      venue: 'ICLR 2024',
      citationCount: 3120,
      venueIf2yr: 14.2,
      doi: null,
      arxivId: '2307.08691',
      keywords: ['Computer Architecture', 'GPU Kernels', 'IO-Aware Attention', 'SRAM'],
      sourceUrl: 'https://arxiv.org/abs/2307.08691',
      collections: ['Computer Architecture', 'LLM Serving'],
      tags: ['GPU', 'Systems'],
      readingStatus: 'UNREAD',
      currentPage: 1,
      progressPercent: 0,
      isFavorite: false,
      pages: [
        '1. Hardware-Aware Tiling\nBy reducing non-matmul FLOPs and tiling Q, K, V blocks into on-chip SRAM, FlashAttention-2 avoids materializing the quadratic attention matrix in HBM.',
        '2. Warp-Level Work Partitioning\nSplitting Q across warps instead of K/V cuts shared-memory synchronization and approaches 72 percent of theoretical peak FP16 throughput on A100 GPUs.',
      ],
    },
  ];

  await withTransaction(async (client) => {
    const aliceRes = await client.query(
      `INSERT INTO users (email, password_hash, name, role, preferred_language)
       VALUES ('alice@researchhub.dev', $1, 'Alice Kim', 'USER', 'ko')
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [userHash]
    );
    const aliceId = Number(aliceRes.rows[0].id);

    const bobRes = await client.query(
      `INSERT INTO users (email, password_hash, name, role, preferred_language)
       VALUES ('bob@researchhub.dev', $1, 'Bob Park', 'USER', 'en')
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [userHash]
    );
    const bobId = Number(bobRes.rows[0].id);

    const adminRes = await client.query(
      `INSERT INTO users (email, password_hash, name, role, preferred_language)
       VALUES ('admin@researchhub.dev', $1, 'System Admin', 'ADMIN', 'ko')
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [adminHash]
    );
    const adminId = Number(adminRes.rows[0].id);

    for (const uid of [aliceId, bobId, adminId]) {
      await client.query(
        `INSERT INTO storage_quotas (user_id, quota_bytes, used_bytes)
         VALUES ($1, $2, 0)
         ON CONFLICT (user_id) DO NOTHING`,
        [uid, env.defaultQuotaBytes]
      );
    }

    // Create hierarchical collections for Alice
    const createCol = async (name, color, parentId = null, description = '') => {
      const r = await client.query(
        `INSERT INTO collections (owner_id, parent_id, name, description, color)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [aliceId, parentId, name, description, color]
      );
      return Number(r.rows[0].id);
    };

    const colSystems = await createCol('Systems Research', '#0f766e', null, 'Core systems and infrastructure');
    const colOS = await createCol('Operating Systems', '#0284c7', colSystems, 'Virtual memory, scheduling, kernels');
    const colArch = await createCol('Computer Architecture', '#2563eb', colSystems, 'GPU microarchitecture and accelerators');
    const colCloud = await createCol('Cloud Computing', '#0891b2', colSystems, 'Distributed serving and cluster scheduling');
    const colAI = await createCol('AI Systems', '#7c3aed', null, 'ML infrastructure and agent runtime');
    const colLLM = await createCol('LLM Serving', '#6d28d9', colAI, 'Inference engines, batching, KV cache');
    const colAgent = await createCol('Agent Harness', '#c026d3', colAI, 'Tool-use loops, harnesses, evaluation');
    const colContext = await createCol('Context Management', '#db2777', colAI, 'Long-context memory hierarchies');

    const collectionMap = {
      'Operating Systems': colOS,
      'Computer Architecture': colArch,
      'Cloud Computing': colCloud,
      'LLM Serving': colLLM,
      'Agent Harness': colAgent,
      'Context Management': colContext,
    };

    // Create tags for Alice
    const tagDefs = [
      ['KV-Cache', '#2563eb'],
      ['Systems', '#0f766e'],
      ['Must-Read', '#dc2626'],
      ['Scheduling', '#d97706'],
      ['Foundational', '#4f46e5'],
      ['Attention', '#7c3aed'],
      ['Agent', '#db2777'],
      ['Memory', '#0891b2'],
      ['GPU', '#059669'],
    ];
    const tagMap = {};
    for (const [name, color] of tagDefs) {
      const t = await client.query(
        `INSERT INTO tags (owner_id, name, normalized_name, color)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (owner_id, normalized_name) DO UPDATE SET color = EXCLUDED.color
         RETURNING id`,
        [aliceId, name, name.toLowerCase(), color]
      );
      tagMap[name] = Number(t.rows[0].id);
    }

    const insertedPaperIds = [];
    let aliceUsedBytes = 0;

    for (let idx = 0; idx < samplePapers.length; idx += 1) {
      const sp = samplePapers[idx];
      const pdfBuffer = buildSamplePdfBuffer({
        title: sp.title,
        author: sp.authors.join(', '),
        subject: sp.venue,
        keywords: sp.keywords.join(', '),
        pages: sp.pages,
      });
      const sha256 = computeSha256(pdfBuffer);
      const fullText = sp.pages.join('\n\n');

      const venueRank = classifyVenueRank(sp.venue);
      const metricsSource = venueRank ? 'openalex+core' : 'openalex';
      const paperRes = await client.query(
        `INSERT INTO papers (
           owner_id, title, abstract, publication_year, venue,
           doi, normalized_doi, arxiv_id, normalized_arxiv_id,
           keywords, source_url, is_favorite, processing_status, pdf_verified,
           file_sha256, full_text,
           citation_count, venue_if_2yr, venue_rank, metrics_source, metrics_updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'METADATA_ONLY', FALSE, $13, $14, $15, $16, $17, $18, now())
         RETURNING id`,
        [
          aliceId,
          sp.title,
          sp.abstract,
          sp.publicationYear,
          sp.venue,
          sp.doi,
          normalizeDoi(sp.doi),
          sp.arxivId,
          normalizeArxivId(sp.arxivId),
          sp.keywords,
          sp.sourceUrl,
          sp.isFavorite,
          minioAvailable ? sha256 : null,
          fullText,
          sp.citationCount ?? null,
          sp.venueIf2yr ?? null,
          venueRank,
          metricsSource,
        ]
      );
      const paperId = Number(paperRes.rows[0].id);
      insertedPaperIds.push(paperId);

      await syncPaperAuthors(client, paperId, sp.authors);

      if (minioAvailable) {
        const storageKey = `users/${aliceId}/papers/${paperId}/v1/seed-paper-${idx + 1}.pdf`;
        await uploadPdfObject(storageKey, pdfBuffer, {
          owner_id: String(aliceId),
          paper_id: String(paperId),
          sha256,
        });

        const fileRes = await client.query(
          `INSERT INTO paper_files (
             owner_id, storage_bucket, storage_key, original_filename,
             mime_type, size_bytes, sha256, page_count, storage_verified, upload_state
           )
           VALUES ($1, $2, $3, $4, 'application/pdf', $5, $6, $7, TRUE, 'STORED')
           RETURNING id`,
          [
            aliceId,
            env.minioBucket,
            storageKey,
            `${sp.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}.pdf`,
            pdfBuffer.length,
            sha256,
            sp.pages.length,
          ]
        );
        const fileId = Number(fileRes.rows[0].id);
        aliceUsedBytes += pdfBuffer.length;

        const verRes = await client.query(
          `INSERT INTO paper_versions (paper_id, version_number, file_id, status, change_note, extracted_text, processed_at)
           VALUES ($1, 1, $2, 'READY', 'Seed sample PDF', $3, now())
           RETURNING id`,
          [paperId, fileId, fullText]
        );
        const versionId = Number(verRes.rows[0].id);

        await client.query(
          `UPDATE papers
           SET current_version_id = $1, pdf_verified = TRUE, processing_status = 'READY'
           WHERE id = $2`,
          [versionId, paperId]
        );

        await client.query(
          `INSERT INTO processing_jobs (paper_id, paper_version_id, idempotency_key, bull_job_id, status, attempts, started_at, finished_at)
           VALUES ($1, $2, $3, $3, 'COMPLETED', 1, now(), now())`,
          [paperId, versionId, `process-paper-${paperId}-v${versionId}`]
        );
      }

      for (const colName of sp.collections) {
        if (collectionMap[colName]) {
          await client.query(
            `INSERT INTO collection_papers (collection_id, paper_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [collectionMap[colName], paperId]
          );
        }
      }

      for (const tagName of sp.tags) {
        if (tagMap[tagName]) {
          await client.query(
            `INSERT INTO paper_tags (paper_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [paperId, tagMap[tagName]]
          );
        }
      }

      const lastReadAt =
        sp.readingStatus !== 'UNREAD'
          ? new Date(Date.now() - idx * 12 * 3600 * 1000).toISOString()
          : null;
      const completedAt = sp.readingStatus === 'COMPLETED' ? lastReadAt : null;

      await client.query(
        `INSERT INTO reading_progress
           (paper_id, owner_id, status, current_page, total_pages, progress_percent, last_read_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          paperId,
          aliceId,
          sp.readingStatus,
          sp.currentPage,
          sp.pages.length,
          sp.progressPercent,
          lastReadAt,
          completedAt,
        ]
      );

      if (sp.readingStatus !== 'UNREAD') {
        await client.query(
          `INSERT INTO reading_history (owner_id, paper_id, from_status, to_status, page_number, progress_percent, recorded_at)
           VALUES ($1, $2, 'UNREAD', $3, $4, $5, $6)`,
          [aliceId, paperId, sp.readingStatus, sp.currentPage, sp.progressPercent, lastReadAt]
        );
      }

      if (sp.note) {
        await client.query(
          `INSERT INTO research_notes (
             paper_id, owner_id, title, content_markdown,
             research_problem, motivation, proposed_method, contributions,
             experimental_results, limitations, future_work, research_ideas
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            paperId,
            aliceId,
            sp.note.title,
            sp.note.contentMarkdown,
            sp.note.researchProblem,
            sp.note.motivation,
            sp.note.proposedMethod,
            sp.note.contributions,
            sp.note.experimentalResults,
            sp.note.limitations,
            sp.note.futureWork,
            sp.note.researchIdeas,
          ]
        );
      }
    }

    await client.query(`UPDATE storage_quotas SET used_bytes = $1 WHERE user_id = $2`, [
      aliceUsedBytes,
      aliceId,
    ]);

    // Link related papers: PagedAttention (0) extends Orca (1); MemGPT (3) relates to PagedAttention (0)
    if (insertedPaperIds.length >= 4) {
      await client.query(
        `INSERT INTO paper_relations (owner_id, source_paper_id, target_paper_id, relation_type, reason)
         VALUES
           ($1, $2, $3, 'EXTENDS', 'vLLM builds on Orca iteration-level scheduling by solving KV-cache memory fragmentation with PagedAttention.'),
           ($1, $4, $2, 'RELATED', 'Both apply OS virtual-memory paging concepts to LLM memory/context management.')
         ON CONFLICT DO NOTHING`,
        [aliceId, insertedPaperIds[0], insertedPaperIds[1], insertedPaperIds[3]]
      );
    }

    // Seed one private paper for Bob so cross-user authorization (Rule R2) can also be verified manually
    const bobPaperRes = await client.query(
      `INSERT INTO papers (owner_id, title, abstract, publication_year, venue, processing_status, pdf_verified)
       VALUES ($1, 'Private Bob Research Draft', 'Confidential draft belonging strictly to Bob.', 2026, 'Internal', 'METADATA_ONLY', FALSE)
       RETURNING id`,
      [bobId]
    );
    await client.query(
      `INSERT INTO reading_progress (paper_id, owner_id, status) VALUES ($1, $2, 'UNREAD')`,
      [bobPaperRes.rows[0].id, bobId]
    );
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seedDatabase()
    .then(() => {
      console.log('Seed data inserted successfully.');
      return pool.end();
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
