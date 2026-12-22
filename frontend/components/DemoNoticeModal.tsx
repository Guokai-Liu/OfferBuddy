"use client";

import { useEffect, useState } from "react";

import { DEMO_MODE, withBase } from "@/lib/demo";
import s from "./DemoNoticeModal.module.css";

const SESSION_KEY = "offerbuddy_demo_notice_seen_v1";
const STAR_CACHE_KEY = "offerbuddy_star_count_cache_v1";
const GITHUB_URL = "https://github.com/nickhuuu/OfferBuddy";

type Milestone = {
  stage: number;
  code: string;
  target: number;
  short: string;
  ready?: boolean;
};

const FALLBACK_MILESTONES: Milestone[] = [
  { stage: 1, code: "LV.1", target: 25, short: "八股速查", ready: true },
  { stage: 2, code: "LV.2", target: 50, short: "深挖话术", ready: false },
  { stage: 3, code: "LV.3", target: 90, short: "真题精选", ready: true },
  { stage: 4, code: "LV.4", target: 120, short: "Prompt包", ready: false },
  { stage: 5, code: "LV.5", target: 170, short: "56场景", ready: true },
  { stage: 6, code: "LV.6", target: 220, short: "简历模板", ready: false },
  { stage: 7, code: "LV.7", target: 300, short: "手撕清单", ready: true },
  { stage: 8, code: "LV.8", target: 400, short: "终极图谱", ready: true },
];

function PixelLock({ color }: { color: string }) {
  return (
    <svg viewBox="0 0 16 16" className={s.pxIcon} shapeRendering="crispEdges" aria-hidden="true">
      <rect x="5" y="2" width="6" height="2" fill={color} />
      <rect x="4" y="4" width="2" height="3" fill={color} />
      <rect x="10" y="4" width="2" height="3" fill={color} />
      <rect x="3" y="7" width="10" height="7" fill={color} />
      <rect x="7" y="9" width="2" height="3" fill="#09090b" />
    </svg>
  );
}

function PixelCheck({ color }: { color: string }) {
  return (
    <svg viewBox="0 0 16 16" className={s.pxIcon} shapeRendering="crispEdges" aria-hidden="true">
      <rect x="2" y="2" width="12" height="12" fill={color} />
      <rect x="4" y="8" width="2" height="2" fill="#052e16" />
      <rect x="6" y="10" width="2" height="2" fill="#052e16" />
      <rect x="8" y="8" width="2" height="2" fill="#052e16" />
      <rect x="10" y="6" width="2" height="2" fill="#052e16" />
    </svg>
  );
}

function getWindow(milestones: Milestone[], stars: number | null): Milestone[] {
  if (milestones.length <= 3) return milestones;
  const cur = stars ?? 0;
  let nextIdx = milestones.findIndex((m) => cur < m.target);
  if (nextIdx === -1) nextIdx = milestones.length - 1;
  let start = Math.max(0, nextIdx - 1);
  if (start + 3 > milestones.length) start = milestones.length - 3;
  return milestones.slice(start, start + 3);
}

export default function DemoNoticeModal({
  forceOpen = false,
  onForceClose,
}: {
  forceOpen?: boolean;
  onForceClose?: () => void;
} = {}) {
  const [open, setOpen] = useState(false);
  const [milestones, setMilestones] = useState<Milestone[]>(FALLBACK_MILESTONES);
  const [stars, setStars] = useState<number | null>(null);

  useEffect(() => {
    if (!DEMO_MODE) return;
    try {
      if (!sessionStorage.getItem(SESSION_KEY)) {
        setOpen(true);
      }
    } catch {
      setOpen(true);
    }
  }, []);

  const visible = DEMO_MODE && (open || forceOpen);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;

    fetch(withBase("/guide/milestones.json"))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d && Array.isArray(d.milestones) && d.milestones.length) {
          setMilestones(d.milestones);
        }
      })
      .catch(() => {});

    try {
      const cached = JSON.parse(sessionStorage.getItem(STAR_CACHE_KEY) || "null");
      if (cached && typeof cached.stars === "number" && Date.now() - cached.ts < 5 * 60 * 1000) {
        setStars(cached.stars);
        return () => {
          cancelled = true;
        };
      }
    } catch {
      /* ignore */
    }

    fetch("https://api.github.com/repos/nickhuuu/OfferBuddy", {
      headers: { Accept: "application/vnd.github+json" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d && typeof d.stargazers_count === "number") {
          setStars(d.stargazers_count);
          try {
            sessionStorage.setItem(
              STAR_CACHE_KEY,
              JSON.stringify({ stars: d.stargazers_count, ts: Date.now() }),
            );
          } catch {
            /* ignore */
          }
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [visible]);

  function close() {
    setOpen(false);
    onForceClose?.();
    try {
      sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    if (!visible) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  if (!visible) return null;

  const unlockedCount = stars === null ? 0 : milestones.filter((m) => stars >= m.target).length;
  const nextMs = stars === null ? milestones[0] : milestones.find((m) => stars < m.target);
  const remain = stars !== null && nextMs ? Math.max(0, nextMs.target - stars) : null;
  const pct =
    stars === null
      ? 16
      : Math.max(6, Math.min(100, (unlockedCount / Math.max(1, milestones.length)) * 100 + (nextMs ? 6 : 0)));
  const windowNodes = getWindow(milestones, stars);

  return (
    <div
      className={s.backdrop}
      role="dialog"
      aria-modal="true"
      aria-labelledby="demo-notice-title"
      onClick={close}
    >
      <div className={`animate-fade-up ${s.modal}`} onClick={(e) => e.stopPropagation()}>
        <div className={s.hazardStripe} aria-hidden="true" />

        <div className={s.header}>
          <div className={s.rivetRow}>
            <span className={s.wipTag}>
              <span className={s.wipDot} />
              PREVIEW · 仅前端交互
            </span>
            <button type="button" onClick={close} className={s.closeIcon} aria-label="关闭弹窗">
              ×
            </button>
          </div>

          <div className={s.ledBoard}>
            <span className={s.warnBadge} aria-hidden="true">★</span>
            <div className={s.ledTitleWrap}>
              <h2 id="demo-notice-title" className={s.ledTitle}>
                OfferBuddy · 预览模式
              </h2>
              <div className={s.ledSub}>BACKEND OFF · 点亮 STAR 解锁关卡</div>
            </div>
          </div>
        </div>

        <div className={s.body}>
          <div className={s.lootPanel}>
            <div className={s.lootHud}>
              <span className={s.lootPill}>{stars === null ? "★ --" : `★ ${stars}`}</span>
              <span className={s.lootCount}>
                {unlockedCount}/{milestones.length} OPEN
              </span>
              {remain !== null && nextMs ? (
                <span className={s.lootNext}>NEXT {nextMs.target}★ (-{remain})</span>
              ) : null}
            </div>

            <div className={s.lootBar} aria-hidden="true">
              <div className={s.lootFill} style={{ width: `${pct}%` }} />
            </div>

            <div className={s.lootGrid}>
              {windowNodes.map((m) => {
                const unlocked = stars !== null && stars >= m.target;
                const isNext = !unlocked && nextMs?.stage === m.stage;
                return (
                  <div
                    key={m.stage}
                    className={`${s.stageChip} ${
                      unlocked ? s.stageUnlocked : isNext ? s.stageNext : s.stageLocked
                    }`}
                  >
                    <div className={s.stageTop}>
                      <span className={s.stageCode}>{m.code}</span>
                      {unlocked ? (
                        <PixelCheck color="#4ade80" />
                      ) : (
                        <PixelLock color={isNext ? "#facc15" : "#94a3b8"} />
                      )}
                    </div>
                    <div className={s.stageStar}>{m.target}★</div>
                    <div className={s.stageName}>{m.short}</div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className={s.actions}>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className={s.btnStar}>
              ⭐ 点亮 Star
            </a>
            <a
              href={withBase("/guide/")}
              target="_blank"
              rel="noreferrer"
              className={s.btnGuide}
            >
              如何写到简历 →
            </a>
            <button type="button" onClick={close} className={s.btnEnter}>
              先体验 Demo
            </button>
          </div>
        </div>

        <div className={s.hazardStripe} aria-hidden="true" />
      </div>
    </div>
  );
}
