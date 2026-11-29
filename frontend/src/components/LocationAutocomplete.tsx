import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Loader2, MapPin } from "lucide-react";

interface LocationAutocompleteProps {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

interface LocationSuggestion {
  id: string;
  label: string;
  city: string;
  region: string;
  countryCode: string;
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    osm_id?: number;
    name?: string;
    city?: string;
    state?: string;
    country?: string;
    countrycode?: string;
  };
}

const US_STATE_ABBR: Record<string, string> = {
  Alabama: "AL",
  Alaska: "AK",
  Arizona: "AZ",
  Arkansas: "AR",
  California: "CA",
  Colorado: "CO",
  Connecticut: "CT",
  Delaware: "DE",
  "District of Columbia": "DC",
  Florida: "FL",
  Georgia: "GA",
  Hawaii: "HI",
  Idaho: "ID",
  Illinois: "IL",
  Indiana: "IN",
  Iowa: "IA",
  Kansas: "KS",
  Kentucky: "KY",
  Louisiana: "LA",
  Maine: "ME",
  Maryland: "MD",
  Massachusetts: "MA",
  Michigan: "MI",
  Minnesota: "MN",
  Mississippi: "MS",
  Missouri: "MO",
  Montana: "MT",
  Nebraska: "NE",
  Nevada: "NV",
  "New Hampshire": "NH",
  "New Jersey": "NJ",
  "New Mexico": "NM",
  "New York": "NY",
  "North Carolina": "NC",
  "North Dakota": "ND",
  Ohio: "OH",
  Oklahoma: "OK",
  Oregon: "OR",
  Pennsylvania: "PA",
  "Rhode Island": "RI",
  "South Carolina": "SC",
  "South Dakota": "SD",
  Tennessee: "TN",
  Texas: "TX",
  Utah: "UT",
  Vermont: "VT",
  Virginia: "VA",
  Washington: "WA",
  "West Virginia": "WV",
  Wisconsin: "WI",
  Wyoming: "WY",
};

const PHOTON_URL = "https://photon.komoot.io/api/";
const SUGGESTION_CACHE = new Map<string, LocationSuggestion[]>();

function formatSuggestion(
  feature: PhotonFeature,
  idx: number,
): LocationSuggestion | null {
  const props = feature.properties;
  if (!props) return null;

  const city = (props.name || props.city || "").trim();
  if (!city) return null;

  const rawState = (props.state || "").trim();
  const countryCode = (props.countrycode || "").toUpperCase();
  const stateAbbr =
    countryCode === "US" && rawState
      ? (US_STATE_ABBR[rawState] ?? rawState)
      : rawState;

  const regionParts: string[] = [];
  if (stateAbbr) regionParts.push(stateAbbr);
  if (countryCode && countryCode !== "US") regionParts.push(countryCode);
  const region = regionParts.join(", ");

  const label =
    countryCode === "US" && stateAbbr
      ? `${city}, ${stateAbbr}`
      : region
        ? `${city}, ${region}`
        : city;

  return {
    id: `${props.osm_id ?? idx}-${label}`,
    label,
    city,
    region: region || countryCode || "",
    countryCode,
  };
}

async function searchLocations(
  query: string,
  signal: AbortSignal,
): Promise<LocationSuggestion[]> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length < 2) return [];

  const cached = SUGGESTION_CACHE.get(normalized);
  if (cached) return cached;

  const params = new URLSearchParams({
    q: query.trim(),
    limit: "8",
    lang: "en",
    layer: "city",
    lat: "39.8283",
    lon: "-98.5795",
  });

  const response = await fetch(`${PHOTON_URL}?${params.toString()}`, {
    signal,
    headers: { Accept: "application/json" },
  });

  if (!response.ok) return [];
  const data = (await response.json()) as { features?: PhotonFeature[] };
  const features = Array.isArray(data.features) ? data.features : [];

  const seen = new Set<string>();
  const parsed: LocationSuggestion[] = [];

  for (let i = 0; i < features.length; i++) {
    const item = formatSuggestion(features[i], i);
    if (!item) continue;
    const key = item.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parsed.push(item);
  }

  // Prioritize US cities first while preserving Photon relevance order within each group
  parsed.sort((a, b) => {
    const aUs = a.countryCode === "US" ? 0 : 1;
    const bUs = b.countryCode === "US" ? 0 : 1;
    return aUs - bUs;
  });

  const limited = parsed.slice(0, 6);
  SUGGESTION_CACHE.set(normalized, limited);
  return limited;
}

export default function LocationAutocomplete({
  id,
  label,
  value,
  placeholder = "Search city, state",
  disabled = false,
  onChange,
}: LocationAutocompleteProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const suppressFetchRef = useRef(false);

  const [suggestions, setSuggestions] = useState<LocationSuggestion[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);

  // Close dropdown on outside click
  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
        setHighlightedIndex(-1);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  // Debounced Photon autocomplete query
  useEffect(() => {
    if (suppressFetchRef.current) {
      suppressFetchRef.current = false;
      return;
    }

    const trimmed = value.trim();
    if (trimmed.length < 2 || !isOpen) {
      setSuggestions([]);
      setIsSearching(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsSearching(true);
      try {
        const results = await searchLocations(trimmed, controller.signal);
        setSuggestions(results);
        setHighlightedIndex(results.length > 0 ? 0 : -1);
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          setSuggestions([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsSearching(false);
        }
      }
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [value, isOpen]);

  function selectSuggestion(item: LocationSuggestion) {
    suppressFetchRef.current = true;
    onChange(item.label);
    setSuggestions([]);
    setIsOpen(false);
    setHighlightedIndex(-1);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!isOpen || suggestions.length === 0) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlightedIndex((prev) =>
        prev < suggestions.length - 1 ? prev + 1 : 0,
      );
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlightedIndex((prev) =>
        prev > 0 ? prev - 1 : suggestions.length - 1,
      );
    } else if (event.key === "Enter" && highlightedIndex >= 0) {
      event.preventDefault();
      selectSuggestion(suggestions[highlightedIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setIsOpen(false);
      setHighlightedIndex(-1);
    }
  }

  const showDropdown =
    isOpen && value.trim().length >= 2 && (isSearching || suggestions.length > 0);

  return (
    <div ref={containerRef} className="relative">
      <label
        htmlFor={id}
        className="mb-1 block text-[11px] font-medium text-[#A1A1AA]"
      >
        {label}
      </label>

      <div className="relative">
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={showDropdown}
          aria-autocomplete="list"
          aria-controls={`${id}-listbox`}
          autoComplete="off"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setIsOpen(true);
          }}
          onFocus={() => {
            if (value.trim().length >= 2) {
              setIsOpen(true);
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          className="w-full rounded-md border border-[#27272A] bg-[#18181B] py-1.5 pr-8 pl-2.5 text-sm text-[#FAFAFA] placeholder-[#52525B] transition-colors hover:border-[#3F3F46] focus:border-[#52525B] focus:outline-none disabled:opacity-60"
        />

        {isSearching && (
          <Loader2 className="pointer-events-none absolute top-1/2 right-2.5 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[#71717A]" />
        )}
      </div>

      {showDropdown && (
        <ul
          id={`${id}-listbox`}
          role="listbox"
          className="absolute z-40 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-[#27272A] bg-[#111114] py-1 shadow-lg"
        >
          {isSearching && suggestions.length === 0 ? (
            <li className="px-2.5 py-2 text-xs text-[#71717A]">
              Searching cities...
            </li>
          ) : (
            suggestions.map((item, idx) => {
              const isHighlighted = idx === highlightedIndex;
              return (
                <li
                  key={item.id}
                  role="option"
                  aria-selected={isHighlighted}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectSuggestion(item);
                  }}
                  className={`flex cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-xs transition-colors ${
                    isHighlighted
                      ? "bg-[#27272A] text-[#FAFAFA]"
                      : "text-[#D4D4D8] hover:bg-[#18181B]"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <MapPin className="h-3 w-3 shrink-0 text-[#71717A]" />
                    <span className="truncate font-medium">{item.city}</span>
                  </span>
                  {item.region && (
                    <span className="shrink-0 font-mono text-[11px] text-[#71717A]">
                      {item.region}
                    </span>
                  )}
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}

