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
  active?: boolean;
};

const FALLBACK_MILESTONES: Milestone[] = [
  { stage: 1, code: "LV.1", target: 25, short: "八股速查手册", ready: true, active: true },
  { stage: 2, code: "LV.2", target: 50, short: "81页深挖拆解卡", ready: true, active: true },
  { stage: 3, code: "LV.3", target: 90, short: "真题分类精选包", ready: true, active: true },
  { stage: 4, code: "LV.4", target: 120, short: "AI复盘Prompt宝典", ready: true, active: true },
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

  const activeList = milestones.filter((m) => m.active !== false);
  const displayList = activeList.length ? activeList : milestones.slice(0, 4);
  const unlockedCount = stars === null ? 0 : displayList.filter((m) => stars >= m.target).length;
  const nextMs = stars === null ? displayList[0] : displayList.find((m) => stars < m.target);
  const remain = stars !== null && nextMs ? Math.max(0, nextMs.target - stars) : null;
  const maxTarget = displayList[displayList.length - 1]?.target ?? 120;
  const pct =
    stars === null ? 24 : Math.max(8, Math.min(100, Math.round((stars / maxTarget) * 100)));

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
              在线预览 · 4 份求职资料已就绪
            </span>
            <button type="button" onClick={close} className={s.closeIcon} aria-label="关闭弹窗">
              ×
            </button>
          </div>

          <div className={s.ledBoard}>
            <span className={s.warnBadge} aria-hidden="true">★</span>
            <div className={s.ledTitleWrap}>
              <h2 id="demo-notice-title" className={s.ledTitle}>
                点亮 Star，领取更多实用就业资料
              </h2>
              <div className={s.ledSub}>达成目标自动开放 · 免费下载</div>
            </div>
          </div>
        </div>

        <div className={s.body}>
          <div className={s.lootPanel}>
            <div className={s.lootHud}>
              <span className={s.lootPill}>{stars === null ? "★ --" : `★ ${stars}`}</span>
              <span className={s.lootCount}>
                {unlockedCount}/{displayList.length} 可领
              </span>
              {remain !== null && nextMs ? (
                <span className={s.lootNext}>距 {nextMs.code} -{remain}★</span>
              ) : null}
            </div>

            <div className={s.lootBar} aria-hidden="true">
              <div className={s.lootFill} style={{ width: `${pct}%` }} />
            </div>

            <div className={s.lootGrid}>
              {displayList.map((m) => {
                const unlocked = stars !== null && stars >= m.target;
                const rem = stars === null ? m.target : Math.max(0, m.target - stars);
                return (
                  <div
                    key={m.stage}
                    className={`${s.stageChip} ${unlocked ? s.stageUnlocked : s.stageLocked}`}
                  >
                    <div className={s.stageTop}>
                      <span className={s.stageCode}>{m.code} · {m.target}★</span>
                      {unlocked ? (
                        <PixelCheck color="#4ade80" />
                      ) : (
                        <PixelLock color="#fca5a5" />
                      )}
                    </div>
                    <div className={s.stageName}>{m.short}</div>
                    <div className={unlocked ? s.badgeClaimable : s.badgeLocked}>
                      {unlocked ? "可领取" : `不可领取 -${rem}★`}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className={s.actions}>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className={s.btnStar}>
              ⭐ 点亮 Star 解锁资料
            </a>
            <a
              href={withBase("/guide/#gift-map")}
              target="_blank"
              rel="noreferrer"
              className={s.btnGuide}
            >
              领取已解锁资料 →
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
