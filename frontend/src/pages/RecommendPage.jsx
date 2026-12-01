import { useEffect, useMemo, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { fetchRealRecommendations } from '../api/recommendations.js'
import StateMessage, { softButtonClass } from '../components/StateMessage.jsx'
import ListingCard from '../components/recommend/ListingCard.jsx'
import { LISTING_GRID } from '../components/recommend/listingGrid.js'
import TopRecommendations from '../components/recommend/TopRecommendations.jsx'
import { card, sectionLabel, serifTitle } from '../components/ui.js'
import { NOTICE_DATA_DATE, REGION_OPTIONS, RENTAL_PREFERENCE_OPTIONS } from '../constants/condition.js'
import { formatDate } from '../utils/format.js'
import { SCORE_LABELS } from '../utils/scoreLabels.js'
import { buildRankingInput } from '../utils/rankingInput.js'

// 값이 null(미확인·공고 예정)인 공고는 정렬에서 맨 뒤로 보낸다
const byNullsLast = (a, b, compare) => {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  return compare(a, b)
}

const ascending = (x, y) => x - y

// 임대료는 사용자에게 적용되는 확정 금액을 먼저, 확정 전 목록은 요약 참고 가격 순으로 뒤에 둔다
const SORT_OPTIONS = [
  {
    value: 'rent',
    label: '월 임대료 낮은 순',
    compare: (a, b) =>
      byNullsLast(a.applicableRent, b.applicableRent, ascending) ||
      byNullsLast(a.referenceRent, b.referenceRent, ascending),
  },
  { value: 'deposit', label: '보증금 낮은 순', compare: (a, b) => byNullsLast(a.deposit, b.deposit, ascending) },
  { value: 'area', label: '전용면적 넓은 순', compare: (a, b) => byNullsLast(a.area, b.area, (x, y) => y - x) },
  {
    value: 'deadline',
    label: '접수 마감일 순',
    compare: (a, b) => byNullsLast(a.recruitEnd, b.recruitEnd, (x, y) => x.localeCompare(y)),
  },
]

function getHeading(status, count) {
  if (status === 'loading') {
    return { title: '맞는 공고를 찾고 있어요', subtitle: '입력하신 조건으로 경기 남부 공고를 확인하는 중입니다.' }
  }
  if (status === 'error') {
    return { title: '공고를 불러오지 못했어요', subtitle: '조건은 그대로 두었으니 다시 시도해 보세요.' }
  }
  if (count === 0) {
    return { title: '맞는 공고가 아직 없어요', subtitle: '조건을 조금 바꾸면 다른 공고가 보일 수 있어요.' }
  }
  // 자격 판정과 별개인 지역·월세 탐색 결과다. '신청 가능'으로 보이는 문구는 쓰지 않는다.
  return {
    title: '내 조건에 맞는 추천 주택',
    subtitle: '접수 중이거나 접수 예정인 공고를 내가 고른 우선순위로 점수를 매겨 보여줘요.',
  }
}

const chip = 'flex items-center gap-1.5 rounded-full border border-fit-line2 bg-white px-3.5 py-2 text-[14px]'

function RecommendContent({ condition }) {
  const navigate = useNavigate()
  const [sortKey, setSortKey] = useState('rent')

  // 맞춤 추천 TOP 3. 참고용 공고 목록을 받은 뒤 추천 점수 API에 넘긴다.
  // TODO: 공고별 자격판정 API가 나오면 judgments 를 채우고, 엑셀 공고가 연결되면 notices 입력을 바꾼다.
  const [rankingState, setRankingState] = useState({ status: 'loading' })
  const [rankingAttempt, setRankingAttempt] = useState(0)
  const rankingWeights = useMemo(() => buildRankingInput(condition).weights, [condition])
  const { status, message } = rankingState

const items = useMemo(() => {
  const result = rankingState.result

  if (!result) return []

  // TOP 3에 들어가지 않은 공고. 왜 빠졌는지를 카드 안내 문장으로 붙인다.
  const groups = [
    ...(result.needs_review ?? []).map((notice) => [
      notice,
      notice.review_items?.length
        ? `확인 필요: ${notice.review_items.join(', ')}`
        : '공고문에서 세부 자격 확인이 필요해요.',
    ]),
    ...(result.ineligible ?? []).map((notice) => [notice, '입력한 조건으로는 기본 조건 미충족 항목이 있어요.']),
    ...(result.unverified ?? []).map((notice) => [notice, '이 공고의 청년 자격 기준은 아직 판정하지 않았어요.']),
    ...(result.closed ?? []).map((notice) => [notice, '접수가 마감된 공고예요.']),
  ]

  return groups.map(([notice, reason]) => ({
    id: notice.id,
    name: notice.name,
    address: notice.address ?? notice.region,
    area: notice.area_sqm ?? null,
    deposit: notice.deposit ?? null,
    referenceRent: notice.applicable_monthly_rent ?? null,
    applicableRent: null,
    priceLabel: '계층별 임대조건 참고 가격',
    recruitStart: notice.application_start,
    recruitEnd: notice.application_end,
    recruitmentStatus: notice.notice_status,
    statusLabel: {
      open: '접수 중',
      upcoming: '접수 예정',
      closed: '접수 마감'
    }[notice.notice_status] ?? '확인 필요',
    noticeUrl: notice.notice_url,
    cautions: [
      reason,
      '최종 자격과 적용 임대조건은 공고문에서 확인이 필요해요.'
    ]
  }))
}, [rankingState.result])

  useEffect(() => {
    let cancelled = false
    fetchRealRecommendations(condition)
      .then((result) => {
        if (!cancelled) setRankingState({ status: 'success', result })
      })
      .catch((error) => {
        if (!cancelled) setRankingState({ status: 'error', message: error?.message })
      })
    return () => {
      cancelled = true
    }
  }, [condition, rankingAttempt])

  const retryRanking = () => {
    setRankingState({ status: 'loading' })
    setRankingAttempt((count) => count + 1)
  }

  const sortedItems = useMemo(() => {
    if (!items) return []
    const { compare } = SORT_OPTIONS.find((option) => option.value === sortKey)
    return [...items].sort(compare)
  }, [items, sortKey])

  // 모든 공고에 똑같이 붙는 안내 문장은 목록 위에 한 번만 보여주고 카드에서는 뺀다
  const commonCautions = useMemo(() => {
    if (!items || items.length < 2) return []
    return items[0].cautions.filter((caution) => items.every((item) => item.cautions.includes(caution)))
  }, [items])

  const lowestRent = useMemo(() => {
    const rents = (items ?? []).map((item) => item.applicableRent).filter((rent) => rent != null)
    return rents.length > 1 ? Math.min(...rents) : null
  }, [items])

  const retry = retryRanking
  const goBackToCondition = () => navigate('/condition', { state: { condition } })

  const sortSelect = (
    <label className="flex items-center gap-2 text-[14px] text-fit-muted">
      정렬
      <span className="relative">
        <select
          value={sortKey}
          onChange={(event) => setSortKey(event.target.value)}
          className="min-h-[44px] cursor-pointer appearance-none rounded-[10px] border border-fit-border bg-white py-1.5 pl-3 pr-9 text-[15px] text-fit-ink focus:border-fit-amber focus:outline-none focus:ring-2 focus:ring-fit-amber/25"
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <svg aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </span>
    </label>
  )

  const { title, subtitle } = getHeading(status, items?.length)
  const regionLabel = REGION_OPTIONS.find((option) => option.value === condition.region)?.label
  // '공공임대 단지 (행복주택·통합공공임대)' → '공공임대 단지'. 상관없음이면 칩에서 뺀다
  const rentalLabel = condition.rental_preference
    ? RENTAL_PREFERENCE_OPTIONS.find((option) => option.value === condition.rental_preference)?.label.split(' (')[0]
    : null
  // 가중치가 있는 항목만 큰 순서로 (우선순위를 고르지 않았으면 기본 가중치)
  const weightChips = Object.entries(rankingWeights)
    .filter(([key, weight]) => weight > 0 && SCORE_LABELS[key])
    .sort((a, b) => b[1] - a[1])

  return (
    <div className="mx-auto w-full max-w-[1200px] px-6 pb-[88px] pt-14" aria-busy={status === 'loading'}>
      <section aria-labelledby="recommend-title" className="flex flex-wrap items-end justify-between gap-6">
        <div className="min-w-0 flex-[1_1_520px]">
          <p className={sectionLabel}>추천 주택 · 참고용</p>
          <h1 id="recommend-title" className={`${serifTitle} mt-3 break-keep text-[clamp(2rem,3.4vw,2.875rem)] leading-[1.3]`}>
            {title}
          </h1>
          <p className="mt-3.5 max-w-[52ch] text-[17px] leading-[1.7] text-fit-muted">{subtitle}</p>
        </div>
        <div>
          <p className="mb-2 text-[13px] text-fit-muted">내 조건 · 우선순위 가중치</p>
          <ul className="flex flex-wrap gap-1.5">
            <li className={chip}>{[rentalLabel, regionLabel].filter(Boolean).join(' · ')}</li>
            {condition.max_rent != null && <li className={chip}>월 임대료 {condition.max_rent.toLocaleString('ko-KR')}만원 이하</li>}
            {weightChips.map(([key, weight], index) => (
              <li key={key} className={chip}>
                <b className="text-fit-amber">{index + 1}</b>
                {SCORE_LABELS[key]} {weight}%
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="mt-10 flex flex-col gap-14">
        {(
          <TopRecommendations
            state={rankingState}
            weights={rankingWeights}
            onRetry={retryRanking}
            onEdit={goBackToCondition}
            referenceCount={items?.length ?? 0}
            budget={{
              rent: condition.max_rent != null ? condition.max_rent * 10000 : null,
              deposit: condition.max_deposit != null ? condition.max_deposit * 10000 : null,
            }}
          />
        )}

        {status === 'loading' && <StateMessage variant="loading" bordered message="공고를 불러오고 있어요…" />}

        {status === 'error' && (
          <StateMessage variant="error" bordered message={message}>
            <button type="button" onClick={retry} className={softButtonClass}>
              다시 시도
            </button>
            <button type="button" onClick={goBackToCondition} className={softButtonClass}>
              조건 수정하기
            </button>
          </StateMessage>
        )}

        {status === 'success' && items.length === 0 && (
          <StateMessage
            variant="empty"
            bordered
            message={
              condition.region !== 'all'
                ? '선택한 지역에 맞는 공고가 없어요. 희망 지역을 "경기 남부 전체"로 바꿔 보세요.'
                : condition.max_rent != null
                  ? '조건에 맞는 공고가 없어요. 월 임대료 상한을 높이거나 다른 조건으로 다시 찾아보세요.'
                  : '조건에 맞는 공고가 없어요. 다른 조건으로 다시 찾아보세요.'
            }
          >
            <button type="button" onClick={goBackToCondition} className={softButtonClass}>
              조건 수정하기
            </button>
          </StateMessage>
        )}

        {status === 'success' && items.length > 0 && (
          <section id="reference" aria-labelledby="reference-title" className={`${card} scroll-mt-6 px-7 pb-2 pt-7`}>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 id="reference-title" className="text-[20px] font-bold" role="status">
                  참고용 공고 <span className="text-fit-deep">{items.length}건</span>
                </h2>
                <p className="mt-1.5 text-[15px] leading-[1.6] text-fit-muted">
                  TOP 3에 들어가지 않은 공고예요. 공고마다 빠진 이유를 함께 적어 두었어요.
                </p>
              </div>
              {sortSelect}
            </div>
            {commonCautions.length > 0 && (
              <ul className="mt-4 list-disc space-y-0.5 rounded-xl bg-fit-bg px-4 py-3 pl-8 text-[13px] text-fit-muted">
                {commonCautions.map((caution) => (
                  <li key={caution}>{caution}</li>
                ))}
              </ul>
            )}
            <div className="mt-4 overflow-x-auto">
              <div aria-hidden="true" className={`hidden border-b border-fit-line2 px-3.5 py-2.5 text-[13px] text-fit-muted ${LISTING_GRID}`}>
                <span>단지</span>
                <span>전용</span>
                <span className="text-right">보증금</span>
                <span className="text-right">월 임대료</span>
                <span>상태</span>
                <span className="w-[60px]" />
              </div>
              {sortedItems.map((listing) => (
                <ListingCard
                  key={listing.id}
                  listing={{ ...listing, cautions: listing.cautions.filter((caution) => !commonCautions.includes(caution)) }}
                  isLowestRent={lowestRent != null && listing.applicableRent === lowestRent}
                  budgetWon={condition.max_rent != null ? condition.max_rent * 10000 : null}
                />
              ))}
            </div>
            <p className="border-t border-fit-line px-3.5 pb-5 pt-3.5 text-[13px] text-fit-muted">
              금액은 내 계층에 맞는 임대조건 중 하나를 보여준 참고값이에요. 공고 데이터 기준일 {formatDate(rankingState.result?.data_date ?? NOTICE_DATA_DATE)}
            </p>
          </section>
        )}
      </div>
    </div>
  )
}

export default function RecommendPage() {
  const { state, key } = useLocation()
  const condition = state?.condition

  // 폼을 거치지 않고 직접 들어온 경우(새로고침 포함 state 유실) 조건 입력으로 돌려보낸다
  if (!condition) return <Navigate to="/" replace />

  return <RecommendContent key={key} condition={condition} />
}
