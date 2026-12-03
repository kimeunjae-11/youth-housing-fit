
from datetime import date
from service import read
from housing_recommender import Assessment
from recommendation_rank import _score, DEFAULT_WEIGHTS
from recommendation_rank import rank_notices


def load_real_notices(today=None):
    today = today or date.today()
    data = read('gyeonggi-south-notices.json')
    notices = []

    # 단지ID를 기준으로 단지 정보 저장
    complexes = {
        row['단지ID']: row
        for row in data['단지']
    }

    for notice in data['공고']:
        notice_id = notice['공고ID']

        start = date.fromisoformat(notice['접수시작일'])
        end = date.fromisoformat(notice['접수마감일'])

        # 현재 날짜 기준 모집상태 계산
        if today > end:
            status = 'closed'
        elif today < start:
            status = 'upcoming'
        else:
            status = 'open'

        # 공고별 임대조건 연결
        rental_conditions = []

        for rental in data['임대조건']:
            if rental['공고ID'] == notice_id:
                complex_info = complexes.get(
                    rental['단지ID'], {}
                )

                rental_conditions.append({
                    **rental,
                    '단지정보': complex_info
                })

        # 공고별 자격기준 연결
        eligibility_rules = [
            rule
            for rule in data['자격기준']
            if rule['공고ID'] == notice_id
        ]

        notices.append({
            'id': notice_id,
            'name': notice['공고명'],
            'region': notice['대상지역'],
            'housing_type': notice['공고유형'],
            'provider': notice['공급기관'],
            'application_start': notice['접수시작일'],
            'application_end': notice['접수마감일'],
            'notice_status': status,
            'notice_url': notice['원문링크'],
            'rental_conditions': rental_conditions,
            'eligibility_rules': eligibility_rules
        })

    return notices


def filter_rental_conditions(notice, category, has_income=None):
    conditions = []

    for rental in notice['rental_conditions']:
        rental_category = rental['자격계층']
        rental_type = rental['계층']

        # 대학생과 무소득 청년의 공통 임대조건
        shared_student = (
            category == '대학생'
            and rental_type == '대학생/청년(소득無)'
        )

        # 자격계층 확인
        if rental_category != category and not shared_student:
            continue

        # 청년의 소득 유무에 따른 임대조건 구분
        if category == '청년':
            if '소득無' in rental_type and has_income is not False:
                continue

            if '소득有' in rental_type and has_income is not True:
                continue

        conditions.append(rental)

    return conditions


def assess_youth_rule(rule, profile):
    result = Assessment()

    # 나이 조건
    age = profile.get('age_years')
    min_age = rule.get('최소나이')
    max_age = rule.get('최대나이')

    if min_age is not None and max_age is not None:
        result.check(
            None if age is None else min_age <= age <= max_age,
            '연령'
        )

    # 혼인 조건
    if rule.get('혼인조건') == '혼인중아님':
        married = profile.get('married')

        result.check(
            None if married is None else not married,
            '혼인 여부'
        )

    # 무주택 조건
    if rule.get('무주택요건') == 'Y':
        owns_home = profile.get('applicant_owns_home')

        result.check(
            None if owns_home is None else not owns_home,
            '무주택'
        )

    # 자동차 조건
    car_limit = rule.get('자동차상한(원)')
    owns_vehicle = profile.get('owns_vehicle')
    car_value = profile.get('vehicle_value_krw')

    if car_limit is not None:
        if owns_vehicle is False:
            result.check(True, '자동차 기준')
        elif car_value is not None:
            result.check(car_value <= car_limit, '자동차 기준')
        else:
            result.check(None, '자동차 기준')

    # 청약저축 조건
    if rule.get('청약저축필요') == 'Y':
        result.check(
            profile.get('has_subscription'),
            '청약저축'
        )

    # 소득 기준 (본인 1인 가구 기준)
    if rule.get('소득적용') != '배제':
        income = profile.get('monthly_income_krw')
        income_limit = rule.get('소득상한_1인(원/월)')

        result.check(
            None if income is None or income_limit is None
            else income <= income_limit,
            '공고별 소득 기준'
        )

    # 총자산 기준
    if rule.get('자산적용') != '배제':
        assets = profile.get('total_assets_krw')
        assets_limit = rule.get('총자산상한(원)')

        result.check(
            None if assets is None or assets_limit is None
            else assets <= assets_limit,
            '공고별 총자산 기준'
        )

    # 미확인 항목
    for item in rule.get('미확인항목', []):
        result.check(None, item)

    # 공고별 추가 확인 조건
    if rule['공고ID'] == 'N18':
        result.check(None, '창업 관련 자격 및 증빙 확인')
    elif rule['공고ID'] in ('N12', 'N16'):
        result.check(None, '소득 심사 범위 및 세부조건 확인')

    return result


def build_judgments(notices, profile):
    judgments = {}

    for notice in notices:
        for rule in notice['eligibility_rules']:
            if rule['계층'] != '청년':
                continue

            result = assess_youth_rule(rule, profile)

            if result.failed:
                status = 'not_met'
            elif result.missing:
                status = 'needs_review'
            else:
                status = 'met'

            judgments[notice['id']] = {
                'status': status,
                'passed': result.passed,
                'missing': result.missing,
                'failed': result.failed
            }

    return judgments


def build_ranking_candidates(notice, category, has_income=None):
    candidates = []

    conditions = filter_rental_conditions(
        notice, category, has_income
    )

    for rental in conditions:
        candidate = {
            **notice,
            'rental_id': rental['임대조건ID'],
            'complex_id': rental['단지ID'],
            'complex_name': rental['단지정보'].get('단지명'),
            'address': rental['단지정보'].get('도로명주소'),
            'housing_size': rental['주택형'],
            'deposit': rental.get('기본보증금(원)'),
            'applicable_monthly_rent': rental.get('월임대료(원)'),
            'area_sqm': None
        }

        candidates.append(candidate)

    return candidates


def select_best_candidate(
    notice, category, has_income, preferences,
    weights=None, today=None
):
    today = today or date.today()
    weights = DEFAULT_WEIGHTS if weights is None else weights

    candidates = build_ranking_candidates(
        notice, category, has_income
    )

    if not candidates:
        return None

    # 기존 추천 점수 계산 함수 재사용
    for candidate in candidates:
        score, breakdown, reasons = _score(
            candidate, preferences, weights, today
        )

        candidate['recommendation_score'] = score
        candidate['score_breakdown'] = breakdown
        candidate['recommendation_reasons'] = reasons

    # 점수가 높은 임대조건부터 정렬
    candidates.sort(
        key=lambda row: (
            row['recommendation_score'] is None,
            -(row['recommendation_score'] or 0),
            row['rental_id']
        )
    )

    return candidates[0]


def recommend_real_notices(
    profile, preferences, category='청년',
    has_income=None, weights=None, today=None
):
    today = today or date.today()

    # 실제 공고 데이터 불러오기
    notices = load_real_notices(today)

    # 사용자 희망 지역에 따른 공고 필터링
    region = preferences.get('region')

    if region and region != 'all':
        notices = [
            notice for notice in notices
            if notice['region'] == region
        ]

    # 선호 임대 방식에 따른 공고 필터링
    rental_preference = preferences.get('rental_preference')

    housing_types = {
        'public_complex': ['행복주택', '국민임대', '통합공공임대'],
        'find_jeonse': ['전세임대'],
        'existing_public_home': ['매입임대', '매입임대(창업특화)'],
        'private_rental': ['공공지원민간임대']
    }

    if rental_preference in housing_types:
        notices = [
            notice for notice in notices
            if notice['housing_type'] in housing_types[rental_preference]
        ]

    # 공고별 자격판정
    judgments = build_judgments(notices, profile)

    candidates = []

    # 공고별 최적 임대조건 선정
    for notice in notices:
        best = select_best_candidate(
            notice,
            category,
            has_income,
            preferences,
            weights,
            today
        )

        if best is not None:
            candidates.append(best)
        else:
            candidates.append(notice)

    # 실제 공고 추천에만 확인 필요 공고 추가 방식 적용
    return rank_notices(
        candidates,
        judgments,
        preferences,
        weights,
        today,
        include_review=True
    )
