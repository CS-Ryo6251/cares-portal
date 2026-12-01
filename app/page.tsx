// Availability expires on the JST date boundary; do not prerender stale positive states.
export const dynamic = 'force-dynamic'
import { applyDirectoryScheme, disabilityServiceTypes } from '@/lib/directory-scheme'
import { getFacilityAvailability, getListingAvailability, facilityAvailability, displayAvailabilityStatus } from '@/lib/provider-availability'
import ServiceTypeFilter from '@/components/ServiceTypeFilter'
import { serviceTypeValues, serviceTypes } from '@/lib/service-types'
import { applyDirectoryArea } from '@/lib/directory-area'
import { getHeartSummaries } from '@/lib/hearts'
import FacilityListCard from '@/components/FacilityListCard'
import { getDirectoryProfiles, directoryProfile } from '@/lib/directory-profiles'
import { getSupabaseClient } from '@/lib/supabase'
import { Search, Trophy } from 'lucide-react'
import Sidebar from '@/components/Sidebar'
import PostCard from '@/components/PostCard'
import GeolocationBanner from '@/components/GeolocationBanner'
import AreaPreferenceRedirect from '@/components/AreaPreferenceRedirect'
import FacilityMapPreview from '@/components/FacilityMapPreview'
import FilterChipLink from '@/components/FilterChipLink'
import { vacancyStatusMap } from '@/lib/constants'

const postCategories = [
  { key: '', label: 'すべて' },
  { key: 'daily', label: '日常' },
  { key: 'notice', label: 'お知らせ' },
  { key: 'event', label: 'イベント' },
  { key: 'availability', label: '空き情報' },
  { key: 'recruitment', label: '求人' },
  { key: 'staff', label: 'スタッフ紹介' },
  { key: 'volunteer', label: 'ボランティア' },
  { key: 'other', label: 'その他' },
]

const serviceTypeFilters = [
  { key: '', label: 'すべて' },
  { key: '居宅介護支援', label: '居宅介護支援' },
  { key: '通所介護', label: 'デイサービス' },
  { key: '介護老人福祉施設', label: '特養' },
  { key: '介護老人保健施設', label: '老健' },
  { key: '認知症対応型共同生活介護', label: 'グループホーム' },
  { key: '訪問介護', label: '訪問介護' },
  { key: '訪問看護', label: '訪問看護' },
  { key: '小規模多機能型居宅介護', label: '小規模多機能' },
  { key: '短期入所生活介護', label: 'ショートステイ' },
]

function calculateScore(post: any, userArea: string | undefined): number {
  // 鮮度スコア (40%)
  const ageHours = (Date.now() - new Date(post.created_at).getTime()) / (1000 * 60 * 60)
  let freshnessScore = 0
  if (ageHours < 24) freshnessScore = 100
  else if (ageHours < 72) freshnessScore = 80
  else if (ageHours < 168) freshnessScore = 60  // 7日
  else if (ageHours < 720) freshnessScore = 30  // 30日
  else freshnessScore = 10

  // エリア近接スコア (25%)
  let areaScore = 50 // デフォルト（エリア未指定時）
  if (userArea) {
    const facilityAddress = post.facility_portal_profiles?.facilities?.address || ''
    if (facilityAddress.includes(userArea)) areaScore = 100
    else areaScore = 20
  }

  // エンゲージメントスコア (15%)
  const views = post.view_count || 0
  const favorites = post.favorite_count || 0
  const engagementRaw = views + favorites * 5
  const engagementScore = Math.min(100, engagementRaw / 2)

  // 受入状況スコア (10%)
  const acceptanceStatus = post.facility_portal_profiles?.acceptance_status || 'unknown'
  const acceptanceScores: Record<string, number> = {
    has_vacancy: 100,
    conditional: 70,
    no_vacancy: 10,
    accepting: 100,
    limited: 70,
    waitlist: 40,
    not_accepting: 10,
    unknown: 30,
  }
  const acceptScore = acceptanceScores[acceptanceStatus] || 30

  return (
    freshnessScore * 0.4 +
    areaScore * 0.25 +
    engagementScore * 0.15 +
    acceptScore * 0.1
  )
}

function applyDiversityShuffle(posts: any[]): any[] {
  if (posts.length <= 1) return posts

  const result: any[] = [posts[0]]
  const remaining = posts.slice(1)

  for (let i = 0; i < remaining.length; i++) {
    const candidate = remaining[i]
    const recentInResult = result.slice(-2)

    // 同じ施設が3連続しないようチェック
    const sameFacilityCount = recentInResult.filter(
      (p: any) => p.facility_id === candidate.facility_id
    ).length
    if (sameFacilityCount >= 2) {
      // 後ろにずらす（次の異なる施設/カテゴリの投稿を先に入れる）
      const swapIdx = remaining.slice(i + 1).findIndex(
        (p: any) => p.facility_id !== candidate.facility_id && p.category !== candidate.category
      )
      if (swapIdx !== -1) {
        const actualIdx = i + 1 + swapIdx
        ;[remaining[i], remaining[actualIdx]] = [remaining[actualIdx], remaining[i]]
        result.push(remaining[i])
        continue
      }
    }

    // 同じカテゴリが3連続しないようチェック
    const sameCategoryCount = recentInResult.filter(
      (p: any) => p.category === candidate.category
    ).length
    if (sameCategoryCount >= 2) {
      const swapIdx = remaining.slice(i + 1).findIndex(
        (p: any) => p.category !== candidate.category
      )
      if (swapIdx !== -1) {
        const actualIdx = i + 1 + swapIdx
        ;[remaining[i], remaining[actualIdx]] = [remaining[actualIdx], remaining[i]]
        result.push(remaining[i])
        continue
      }
    }

    result.push(candidate)
  }

  return result
}

async function getFeedPosts(searchParams: { [key: string]: string | undefined }) {
  const supabase = getSupabaseClient()

  let query = supabase
    .from('facility_portal_posts')
    .select(`
      id,
      facility_id,
      title,
      content,
      category,
      link_url,
      view_count,
      favorite_count,
      created_at,
      facility_portal_post_media (
        id, media_url, media_type, sort_order
      ),
      facility_portal_profiles!inner (
        acceptance_status,
        is_published,
        phone,
        icon_url,
        facilities!inner (
          name, address, service_type, phone
        )
      )
    `)
    .eq('status', 'published')
    .eq('facility_portal_profiles.is_published', true)
    .order('created_at', { ascending: false })
    .limit(30)

  if (searchParams.scheme === 'welfare') query = query.in('facility_portal_profiles.facilities.service_type', disabilityServiceTypes)
  if (searchParams.scheme === 'care') query = query.in('facility_portal_profiles.facilities.service_type', serviceTypes.filter(type => !(disabilityServiceTypes as readonly string[]).includes(type)))
  if (searchParams.service_type) {
    query = query.in('facility_portal_profiles.facilities.service_type', serviceTypeValues(searchParams.service_type))
  }

  if (searchParams.category) {
    if (searchParams.category === 'event') {
      query = query.in('category', ['event', 'training'])
    } else {
      query = query.eq('category', searchParams.category)
    }
  }

  if (searchParams.area) {
    const area = searchParams.area
    if (area.includes(':')) {
      // Prefecture:city1,city2 format — filter by each city
      const [pref, citiesStr] = area.split(':')
      const cities = citiesStr.split(',').filter(Boolean)
      if (cities.length > 0) {
        // OR filter: address contains any of the cities
        const cityFilters = cities.map(c => `address.ilike.%${pref}${c}%`).join(',')
        query = query.or(cityFilters, { referencedTable: 'facility_portal_profiles.facilities' })
      } else {
        query = query.ilike('facility_portal_profiles.facilities.address', `%${pref}%`)
      }
    } else {
      query = query.ilike('facility_portal_profiles.facilities.address', `%${area}%`)
    }
  }

  const { data, error } = await query

  if (error) {
    console.error('Feed取得エラー:', error)
    return []
  }

  let posts = (data || []) as any[]
  const availability = await getFacilityAvailability(posts.map(post => post.facility_id))
  posts = posts.map(post => ({ ...post, facility_portal_profiles: { ...post.facility_portal_profiles, acceptance_status: facilityAvailability(availability, post.facility_id, post.facility_portal_profiles?.facilities?.service_type, post.facility_portal_profiles?.acceptance_status) } }))
  if (searchParams.status) posts = posts.filter(post => post.facility_portal_profiles.acceptance_status === displayAvailabilityStatus(searchParams.status))

  // フリーワード検索（クライアント側フィルタ）
  if (searchParams.q) {
    const q = searchParams.q.toLowerCase()
    posts = posts.filter((post) => {
      const profile = post.facility_portal_profiles
      const facility = profile?.facilities
      return (
        post.title?.toLowerCase().includes(q) ||
        post.content?.toLowerCase().includes(q) ||
        facility?.name?.toLowerCase().includes(q)
      )
    })
  }

  // ソートモードに応じた並び替え
  const sortMode = searchParams.sort || 'recommended'

  if (sortMode === 'recommended') {
    // スコアリングで並び替え
    const userArea = searchParams.area
    posts.sort((a, b) => calculateScore(b, userArea) - calculateScore(a, userArea))
    // カテゴリ多様性シャッフル
    posts = applyDiversityShuffle(posts)
  } else if (sortMode === 'popular') {
    // 人気順: view_count + favorite_count * 5 DESC
    posts.sort((a, b) => {
      const scoreA = (a.view_count || 0) + (a.favorite_count || 0) * 5
      const scoreB = (b.view_count || 0) + (b.favorite_count || 0) * 5
      return scoreB - scoreA
    })
  }
  // newest: created_at DESC はSupabaseクエリのデフォルト順のまま

  // PostCard用にデータをマッピング
  return posts.map((post) => {
    const profile = post.facility_portal_profiles
    const facility = profile.facilities
    return {
      post: {
        id: post.id,
        facility_id: post.facility_id,
        title: post.title,
        content: post.content,
        category: post.category,
        link_url: post.link_url,
        view_count: post.view_count || 0,
        favorite_count: post.favorite_count || 0,
        created_at: post.created_at,
        facility_portal_post_media: post.facility_portal_post_media || [],
      },
      facility: {
        name: facility.name,
        address: facility.address,
        facility_type: facility.service_type,
        icon_url: profile.icon_url || null,
      },
      acceptanceStatus: profile.acceptance_status,
    }
  })
}

const FACILITIES_PER_PAGE = 50

function parseCoordinate(value: string | undefined) {
  if (!value) return null
  const coordinate = Number(value)
  return Number.isFinite(coordinate) ? coordinate : null
}

function calculateDistanceKm(fromLat: number, fromLng: number, toLat: number | null, toLng: number | null) {
  if (toLat === null || toLng === null) return Number.POSITIVE_INFINITY
  const earthRadiusKm = 6371
  const latDelta = ((toLat - fromLat) * Math.PI) / 180
  const lngDelta = ((toLng - fromLng) * Math.PI) / 180
  const startLat = (fromLat * Math.PI) / 180
  const endLat = (toLat * Math.PI) / 180
  const haversine =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(startLat) * Math.cos(endLat) * Math.sin(lngDelta / 2) ** 2
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
}

async function getFacilities(searchParams: { [key: string]: string | undefined }): Promise<{
  facilities: any[]
  totalCount: number
  page: number
  totalPages: number
}> {
  const supabase = getSupabaseClient()
  const page = Math.max(1, parseInt(searchParams.page || '1', 10))
  const from = (page - 1) * FACILITIES_PER_PAGE
  const to = from + FACILITIES_PER_PAGE - 1
  const userLatitude = parseCoordinate(searchParams.lat)
  const userLongitude = parseCoordinate(searchParams.lng)
  const hasUserLocation = userLatitude !== null && userLongitude !== null
  // The nationwide total already uses a planner estimate. Skip the preliminary
  // 1,001-row count, which otherwise scans the welfare publication eligibility.
  // Filtered searches retain exact counts for small result sets.
  const hasDirectoryFilters = Boolean(searchParams.scheme || searchParams.area ||
    searchParams.status || searchParams.service_type || searchParams.q)

  let query = supabase
    .from('cares_directory_listing')
    .select('*', { count: hasDirectoryFilters ? 'estimated' : 'planned' })
    .order('is_owner_verified', { ascending: false })
    .order('completeness_score', { ascending: false, nullsFirst: false })
    .order('facility_name', { ascending: true })

  query = applyDirectoryScheme(query, searchParams.scheme)
  query = applyDirectoryArea(query, searchParams.area)

  if (searchParams.status) {
    const statusMap: Record<string, string[]> = {
      has_vacancy: ['has_vacancy', 'accepting'],
      no_vacancy: ['no_vacancy', 'not_accepting'],
      conditional: ['conditional', 'limited', 'waitlist'],
      unknown: ['unknown'],
    }
    const values = statusMap[searchParams.status] || [searchParams.status]
    query = query.in('current_acceptance_status', values)
  }

  // サービス種別フィルター
  if (searchParams.service_type) {
    query = query.in('service_type', serviceTypeValues(searchParams.service_type))
  }

  // フリーワード検索（サーバー側フィルタ）
  if (searchParams.q) {
    const q = searchParams.q
    query = query.or(`facility_name.ilike.%${q}%,address.ilike.%${q}%`)
  }

  if (hasUserLocation) {
    query = query.limit(Math.max(to + 1, 250))
  } else {
    query = query.range(from, to)
  }

  const queryResult = await query
  const data = queryResult.data
  const error = queryResult.error
  const count = queryResult.count

  if (error) {
    console.error('施設取得エラー:', error)
    throw new Error('事業所の検索結果を取得できませんでした。時間をおいて再度お試しください。')
  }

  let rawData = data || []
  if (hasUserLocation) {
    rawData = [...rawData]
      .map((item: any) => ({
        ...item,
        distance_km: calculateDistanceKm(
          userLatitude,
          userLongitude,
          parseCoordinate(item.latitude),
          parseCoordinate(item.longitude)
        ),
      }))
      .sort((a: any, b: any) => {
        if (a.distance_km !== b.distance_km) return a.distance_km - b.distance_km
        if (a.is_owner_verified !== b.is_owner_verified) return a.is_owner_verified ? -1 : 1
        return (b.completeness_score || 0) - (a.completeness_score || 0)
      })
      .slice(from, to + 1)
  }

  const totalCount = count || 0
  const totalPages = Math.ceil(totalCount / FACILITIES_PER_PAGE)

  const listingIds = rawData.map((item: any) => item.id)
  const [heartSummaries, profiles, availability] = await Promise.all([getHeartSummaries(listingIds), getDirectoryProfiles(rawData), getListingAvailability(listingIds)])

  const facilities = rawData.map((item: any) => {

    return {
      id: item.id,
      facility_name: item.facility_name,
      cover_image_url: directoryProfile(item, profiles)?.cover_image_url || null,
      overview: directoryProfile(item, profiles)?.overview || item.overview || null,
      service_type: item.service_type,
      address: item.address,
      latitude: item.latitude ?? null,
      longitude: item.longitude ?? null,
      acceptance_status: availability[item.id]?.status || item.current_acceptance_status,
      availability: availability[item.id],
      source_kind: item.source_kind,
      is_owner_verified: item.is_owner_verified,
      source: item.source,
      completeness_score: item.completeness_score || 0,
      completeness_tier: item.completeness_tier || 'insufficient',
      heart_total: heartSummaries === null ? null : (heartSummaries[item.id]?.total || '0'),
      distance_km: item.distance_km ?? null,
    }
  })

  return { facilities, totalCount, page, totalPages }
}

function buildCategoryUrl(currentParams: { [key: string]: string | undefined }, category: string) {
  const params = new URLSearchParams()
  if (currentParams.scheme) params.set('scheme', currentParams.scheme)
  if (currentParams.view) params.set('view', currentParams.view)
  if (currentParams.area) params.set('area', currentParams.area)
  if (currentParams.lat) params.set('lat', currentParams.lat)
  if (currentParams.lng) params.set('lng', currentParams.lng)
  if (currentParams.status) params.set('status', currentParams.status)
  if (currentParams.q) params.set('q', currentParams.q)
  if (currentParams.service_type) params.set('service_type', currentParams.service_type)
  if (category) params.set('category', category)
  const qs = params.toString()
  return qs ? `/?${qs}` : '/'
}

function buildServiceTypeUrl(currentParams: { [key: string]: string | undefined }, serviceType: string) {
  const params = new URLSearchParams()
  if (currentParams.scheme) params.set('scheme', currentParams.scheme)
  if (currentParams.view) params.set('view', currentParams.view)
  if (currentParams.area) params.set('area', currentParams.area)
  if (currentParams.lat) params.set('lat', currentParams.lat)
  if (currentParams.lng) params.set('lng', currentParams.lng)
  if (currentParams.status) params.set('status', currentParams.status)
  if (currentParams.q) params.set('q', currentParams.q)
  if (serviceType) params.set('service_type', serviceType)
  // ページをリセット
  const qs = params.toString()
  return qs ? `/?${qs}` : '/'
}

function ActiveFilters({ params }: { params: { [key: string]: string | undefined } }) {
  const filters: { key: string; label: string; value: string }[] = []
  const hasLocation = Boolean(params.lat && params.lng)

  if (params.category) {
    const cat = postCategories.find((c) => c.key === params.category)
    filters.push({ key: 'category', label: 'カテゴリ', value: cat?.label || params.category })
  }
  if (params.service_type) {
    const st = serviceTypeFilters.find((s) => s.key === params.service_type)
    filters.push({ key: 'service_type', label: 'サービス種別', value: st?.label || params.service_type })
  }
  if (hasLocation) {
    filters.push({
      key: 'location',
      label: '現在地',
      value: params.area ? `${params.area.replace(':', ' / ')} 周辺` : '現在地周辺',
    })
  } else if (params.area) {
    filters.push({ key: 'area', label: 'エリア', value: params.area.replace(':', ' / ') })
  }
  if (params.status) {
    const statusInfo = vacancyStatusMap[params.status]
    filters.push({ key: 'status', label: '受入状況', value: statusInfo?.label || params.status })
  }
  if (params.q) {
    filters.push({ key: 'q', label: '検索', value: params.q })
  }

  if (filters.length === 0) return null

  return (
    <div className="flex flex-wrap items-center gap-2 mb-5">
      <span className="text-sm text-gray-500">絞り込み:</span>
      {filters.map((filter) => {
        const newParams = new URLSearchParams()
        Object.entries(params).forEach(([k, v]) => {
          if (v && k !== filter.key) newParams.set(k, v)
        })
        if (filter.key === 'location') {
          newParams.delete('area')
          newParams.delete('lat')
          newParams.delete('lng')
        }
        if (filter.key === 'area') {
          newParams.delete('lat')
          newParams.delete('lng')
        }
        const qs = newParams.toString()
        const href = qs ? `/?${qs}` : '/'
        return (
          <FilterChipLink
            key={filter.key}
            href={href}
            clearLocation={filter.key === 'location' || filter.key === 'area'}
          >
            {filter.value}
          </FilterChipLink>
        )
      })}
      {filters.length > 1 && (
        <FilterChipLink
          href={params.view ? `/?view=${params.view}` : '/'}
          clearLocation
          className="text-sm text-gray-400 hover:text-gray-600 ml-1"
        >
          すべてクリア
        </FilterChipLink>
      )}
    </div>
  )
}

function buildTabUrl(currentParams: { [key: string]: string | undefined }, view: string) {
  const params = new URLSearchParams()
  if (view === 'posts') params.set('view', 'posts')
  // Preserve q, area, status, service_type — reset category and sort when switching tabs
  if (currentParams.q) params.set('q', currentParams.q)
  if (currentParams.area) params.set('area', currentParams.area)
  if (currentParams.lat) params.set('lat', currentParams.lat)
  if (currentParams.lng) params.set('lng', currentParams.lng)
  if (currentParams.status) params.set('status', currentParams.status)
  if (currentParams.service_type) params.set('service_type', currentParams.service_type)
  const qs = params.toString()
  return qs ? `/?${qs}` : '/'
}

function buildPageUrl(currentParams: { [key: string]: string | undefined }, page: number) {
  const params = new URLSearchParams()
  if (currentParams.scheme) params.set('scheme', currentParams.scheme)
  if (currentParams.view) params.set('view', currentParams.view)
  if (currentParams.area) params.set('area', currentParams.area)
  if (currentParams.lat) params.set('lat', currentParams.lat)
  if (currentParams.lng) params.set('lng', currentParams.lng)
  if (currentParams.status) params.set('status', currentParams.status)
  if (currentParams.q) params.set('q', currentParams.q)
  if (currentParams.service_type) params.set('service_type', currentParams.service_type)
  if (page > 1) params.set('page', String(page))
  const qs = params.toString()
  return qs ? `/?${qs}` : '/'
}

export default async function FeedPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | undefined }>
}) {
  const params = await searchParams
  const currentSort = params.sort || 'recommended'
  const currentView = params.view || 'facilities'
  const userLatitude = parseCoordinate(params.lat)
  const userLongitude = parseCoordinate(params.lng)
  const posts = currentView === 'posts' ? await getFeedPosts(params) : []
  const facilitiesResult = currentView === 'facilities' ? await getFacilities(params) : { facilities: [], totalCount: 0, page: 1, totalPages: 0 }
  const { facilities, totalCount, page: currentPage, totalPages } = facilitiesResult

  return (
    <div className="flex gap-0">
      <AreaPreferenceRedirect />
      {/* Sidebar - desktop only */}
      <aside aria-label="検索とランキング" className="hidden lg:block w-72 shrink-0 sticky top-16 h-[calc(100vh-4rem)] overflow-y-auto border-r border-gray-100 bg-white">
        <Sidebar searchParams={params} />
      </aside>

      {/* Feed */}
      <div className="min-w-0 w-full flex-1 max-w-3xl mx-auto px-4 py-6 sm:py-8">
        {/* Mobile search bar */}
        <div className="lg:hidden mb-4">
          <form method="GET" action="/">
            {/* Preserve existing filters */}
            {currentView === 'posts' && <input type="hidden" name="view" value="posts" />}
            {params.category && <input type="hidden" name="category" value={params.category} />}
            {params.area && <input type="hidden" name="area" value={params.area} />}
            {params.lat && <input type="hidden" name="lat" value={params.lat} />}
            {params.lng && <input type="hidden" name="lng" value={params.lng} />}
            {params.status && <input type="hidden" name="status" value={params.status} />}
            {params.service_type && <input type="hidden" name="service_type" value={params.service_type} />}
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
              <input
                type="text"
                name="q"
                defaultValue={params.q || ''}
                placeholder="施設名・キーワードで検索"
                className="w-full pl-11 pr-4 py-3 bg-white border border-gray-200 rounded-2xl text-base focus:ring-2 focus:ring-cares-500 focus:border-cares-500 outline-none shadow-sm"
              />
            </div>
          </form>
        </div>

        <section aria-labelledby="home-title" className="mb-5 px-1 py-2 sm:mb-6">
          <h1 id="home-title" className="text-2xl font-bold leading-snug tracking-tight text-slate-900 sm:text-3xl">
            介護・福祉事業所の<span className="whitespace-nowrap">「いま」が見つかる。</span>
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-500">介護・障害福祉・障害児支援の空き状況や日々のようすから、気になる事業所へ。</p>
          <a href="/?view=facilities&scheme=welfare" className="mt-3 inline-flex min-h-11 items-center rounded-full border border-emerald-200 bg-emerald-50 px-4 text-sm font-semibold text-emerald-800 hover:bg-emerald-100">障害福祉・障害児の事業所を探す</a>
        </section>

        {currentView === 'posts' && <GeolocationBanner />}

        {/* Tab switcher */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="flex min-w-[9rem] flex-1 rounded-xl bg-slate-100 p-1">
            <a
              href={buildTabUrl(params, 'facilities')}
              className={`flex-1 text-center px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${
                currentView === 'facilities'
                  ? 'bg-white text-slate-950 shadow-sm'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              施設
            </a>
            <a
              href={buildTabUrl(params, 'posts')}
              className={`flex-1 text-center px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${
                currentView === 'posts'
                  ? 'bg-white text-slate-950 shadow-sm'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              投稿
            </a>
          </div>
        <a href="/ranking" className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl px-2 text-xs font-semibold text-[#526b58] hover:bg-[#f1f4ee] lg:hidden"><Trophy aria-hidden="true" className="h-4 w-4" />応援ランキング</a>
        </div>

        <ServiceTypeFilter />

        {/* Service type pills — facilities tab */}
        {currentView === 'facilities' && (
        <div className="mb-5 -mx-4 px-4">
          <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide">
            {serviceTypeFilters.map((st) => {
              const isActive = (params.service_type || '') === st.key
              return (
                <a
                  key={st.key}
                  href={buildServiceTypeUrl(params, st.key)}
                  className={`shrink-0 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-cares-600 text-white shadow-sm shadow-cares-100'
                      : 'bg-white text-gray-600 border border-gray-200 hover:border-cares-300 hover:text-cares-700'
                  }`}
                >
                  {st.label}
                </a>
              )
            })}
          </div>
        </div>
        )}

        {/* Mobile category pills — posts tab only */}
        {currentView === 'posts' && (
        <div className="lg:hidden mb-5 -mx-4 px-4">
          <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide">
            {postCategories.map((cat) => {
              const isActive = (params.category || '') === cat.key
              return (
                <a
                  key={cat.key}
                  href={buildCategoryUrl(params, cat.key)}
                  className={`shrink-0 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-cares-600 text-white shadow-sm'
                      : 'bg-white text-gray-600 border border-gray-200 hover:border-cares-300 hover:text-cares-600'
                  }`}
                >
                  {cat.label}
                </a>
              )
            })}
          </div>
        </div>
        )}

        {/* Sort selector — posts tab only */}
        {currentView === 'posts' && (
        <div className="mb-4 flex items-center gap-2 overflow-x-auto pb-1 scrollbar-hide">
          {[
            { key: 'recommended', label: 'おすすめ' },
            { key: 'newest', label: '新着順' },
            { key: 'popular', label: '人気順' },
          ].map((sort) => {
            const isActive = currentSort === sort.key
            const sortParams = new URLSearchParams()
            // 既存パラメータを維持
            sortParams.set('view', 'posts')
            if (params.category) sortParams.set('category', params.category)
            if (params.area) sortParams.set('area', params.area)
            if (params.status) sortParams.set('status', params.status)
            if (params.q) sortParams.set('q', params.q)
            if (sort.key !== 'recommended') sortParams.set('sort', sort.key)
            const href = sortParams.toString() ? `/?${sortParams.toString()}` : '/'
            return (
              <a
                key={sort.key}
                href={href}
                className={`text-sm font-semibold transition-colors px-3 py-2 rounded-lg ${
                  isActive ? 'text-gray-900' : 'text-gray-400 hover:text-gray-600'
                }`}
              >
                {sort.label}
              </a>
            )
          })}
        </div>
        )}

        {/* Active filters */}
        <ActiveFilters params={params} />

        {/* Post feed */}
        {currentView === 'posts' && (
        <>
          <div className="space-y-6">
            {posts.map((item) => (
              <PostCard
                key={item.post.id}
                post={item.post}
                facility={item.facility}
                acceptanceStatus={item.acceptanceStatus}
              />
            ))}
          </div>

          {/* Empty state */}
          {posts.length === 0 && (
            <div className="text-center py-20">
              <div className="w-20 h-20 mx-auto mb-6 bg-gray-100 rounded-full flex items-center justify-center">
                <svg className="w-10 h-10 text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9M7 16h6M7 8h6v4H7V8z" />
                </svg>
              </div>
              <p className="text-lg font-medium text-gray-600 mb-2">投稿がありません</p>
              <p className="text-base text-gray-400 mb-6">
                条件を変更して再度お試しください
              </p>
              <a
                href="/"
                className="inline-flex items-center px-5 py-2.5 bg-cares-600 text-white rounded-lg text-base font-medium hover:bg-cares-700 transition-colors"
              >
                すべての投稿を見る
              </a>
            </div>
          )}

          {/* Feed footer */}
          {posts.length > 0 && (
            <div className="text-center py-8 text-sm text-gray-400">
              {posts.length}件の投稿を表示中
            </div>
          )}
        </>
        )}

        {/* Facility list */}
        {currentView === 'facilities' && (
        <>
          <FacilityMapPreview
            facilities={facilities}
            area={params.area}
            userLatitude={userLatitude}
            userLongitude={userLongitude}
          />

          <div className="space-y-4">
            {facilities.map((item: any) => (
              <FacilityListCard key={item.id} id={item.id} name={item.facility_name} serviceType={item.service_type} address={item.address} coverImage={item.cover_image_url} overview={item.overview} total={item.heart_total} isOfficial={Boolean(item.is_owner_verified)} acceptanceStatus={item.acceptance_status} distanceKm={item.distance_km} availability={item.availability} sourceKind={item.source_kind} />
            ))}
          </div>

          {/* Empty state */}
          {facilities.length === 0 && (
            <div className="text-center py-20">
              <div className="w-20 h-20 mx-auto mb-6 bg-gray-100 rounded-full flex items-center justify-center">
                <svg className="w-10 h-10 text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
              </div>
              <p className="text-lg font-medium text-gray-600 mb-2">施設が見つかりません</p>
              <p className="text-base text-gray-400 mb-6">
                条件を変更して再度お試しください
              </p>
              <a
                href="/"
                className="inline-flex items-center px-5 py-2.5 bg-cares-600 text-white rounded-lg text-base font-medium hover:bg-cares-700 transition-colors"
              >
                すべての施設を見る
              </a>
            </div>
          )}

          {/* Pagination */}
          {facilities.length > 0 && (
            <div className="py-8 space-y-4">
              <div className="text-center text-sm text-gray-400">
                約{totalCount.toLocaleString()}件中 {((currentPage - 1) * FACILITIES_PER_PAGE + 1).toLocaleString()}〜{((currentPage - 1) * FACILITIES_PER_PAGE + facilities.length).toLocaleString()}件を表示
              </div>
              {totalPages > 1 && (
                <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
                  {currentPage > 1 && (
                    <a
                      href={buildPageUrl(params, currentPage - 1)}
                      className="inline-flex items-center gap-1 px-3 sm:px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                      </svg>
                      前へ
                    </a>
                  )}
                  {(() => {
                    const pages: (number | '...')[] = []
                    if (totalPages <= 7) {
                      for (let i = 1; i <= totalPages; i++) pages.push(i)
                    } else {
                      pages.push(1)
                      if (currentPage > 3) pages.push('...')
                      for (let i = Math.max(2, currentPage - 1); i <= Math.min(totalPages - 1, currentPage + 1); i++) {
                        pages.push(i)
                      }
                      if (currentPage < totalPages - 2) pages.push('...')
                      pages.push(totalPages)
                    }
                    return pages.map((p, idx) =>
                      p === '...' ? (
                        <span key={`ellipsis-${idx}`} className="px-2 py-2 text-sm text-gray-400">...</span>
                      ) : (
                        <a
                          key={p}
                          href={buildPageUrl(params, p)}
                          className={`inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 text-sm font-medium rounded-lg transition-colors ${
                            p === currentPage
                              ? 'bg-cares-600 text-white'
                              : 'text-gray-700 bg-white border border-gray-200 hover:bg-gray-50'
                          }`}
                        >
                          {p}
                        </a>
                      )
                    )
                  })()}
                  {currentPage < totalPages && (
                    <a
                      href={buildPageUrl(params, currentPage + 1)}
                      className="inline-flex items-center gap-1 px-3 sm:px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      次へ
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                      </svg>
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </>
        )}
      </div>
    </div>
  )
}
