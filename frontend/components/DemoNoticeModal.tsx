"use client";

import { useEffect, useState } from "react";

import { DEMO_MODE, withBase } from "@/lib/demo";
import s from "./DemoNoticeModal.module.css";

const SESSION_KEY = "offerbuddy_demo_notice_seen_v2";
const STAR_CACHE_KEY = "offerbuddy_star_count_cache_v1";
const GITHUB_URL = "https://github.com/nickhuuu/OfferBuddy";

type Milestone = {
  stage: number;
  code: string;
  target: number;
  short: string;
  active?: boolean;
};

const FALLBACK_MILESTONES: Milestone[] = [
  { stage: 1, code: "LV.1", target: 25, short: "八股速查手册", active: true },
  { stage: 2, code: "LV.2", target: 50, short: "81页深挖拆解卡", active: true },
  { stage: 3, code: "LV.3", target: 90, short: "真题分类精选包", active: true },
  { stage: 4, code: "LV.4", target: 120, short: "AI复盘Prompt宝典", active: true },
];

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
  const unlockedList = stars === null ? [] : displayList.filter((m) => stars >= m.target);
  const nextMs = stars === null ? displayList[0] : displayList.find((m) => stars < m.target);
  const remain = stars !== null && nextMs ? Math.max(0, nextMs.target - stars) : null;
  const maxTarget = displayList[displayList.length - 1]?.target ?? 120;
  const fillPct =
    stars === null ? 22 : Math.max(6, Math.min(100, Math.round((stars / maxTarget) * 100)));
  const firstClaimStage = unlockedList[0]?.stage;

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
          <div className={s.rivetRow} aria-hidden="true">
            <span className={s.rivet} />
            <span className={s.wipTag}>
              <span className={s.wipDot} />
              UNDER CONSTRUCTION · PREVIEW
            </span>
            <span className={s.rivet} />
          </div>

          <div className={s.ledBoard}>
            <span className={s.warnBadge} aria-hidden="true">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2.4">
                <path d="M12 3.2 21.5 19.5a1 1 0 0 1-.86 1.5H3.36a1 1 0 0 1-.86-1.5L12 3.2Z" strokeLinejoin="round" />
                <path d="M12 9.5v4.8" strokeLinecap="round" />
                <circle cx="12" cy="17.2" r="1.15" fill="currentColor" stroke="none" />
              </svg>
            </span>
            <div className={s.ledTitleWrap}>
              <h2 id="demo-notice-title" className={s.ledTitle}>
                功能预览模式
              </h2>
              <div className={s.ledSub}>CAUTION // FRONTEND INTERACTION ONLY</div>
            </div>
          </div>
        </div>

        <div className={s.body}>
          <p className={s.message}>
            当前仅展示前端交互，后端算力服务尚未开启，部分功能可能不可用。完整版部署请见 GitHub。
          </p>
          <p className={s.messageWarn}>预览效果不代表最终品质！</p>

          <a
            href={withBase(firstClaimStage ? `/guide/#gift-${firstClaimStage}` : "/guide/#gift-map")}
            target="_blank"
            rel="noreferrer"
            className={s.starStrip}
          >
            <div className={s.starStripTop}>
              <span className={s.starStripTitle}>⭐ 点亮 Star，领取更多实用就业资料</span>
              <span className={s.starStripCount}>{stars === null ? "★ --" : `★ ${stars}`}</span>
            </div>

            <div className={s.starMiniTrack} aria-hidden="true">
              <div className={s.starMiniFill} style={{ width: `${fillPct}%` }} />
              {displayList.map((m, idx) => {
                const unlocked = stars !== null && stars >= m.target;
                const left = Math.round(((idx + 0.5) / displayList.length) * 100);
                return (
                  <span
                    key={m.stage}
                    className={`${s.starMiniDot} ${unlocked ? s.starMiniDotDone : ""}`}
                    style={{ left: `${left}%` }}
                  />
                );
              })}
            </div>

            <div className={s.starStripFoot}>
              {unlockedList.length > 0 ? (
                <span className={s.badgeOpen}>
                  {unlockedList[0].code} 可领取 →
                </span>
              ) : (
                <span className={s.starStripMeta}>前 4 关实用求职资料已就绪</span>
              )}
              <span className={s.starStripMeta}>
                {remain !== null && nextMs
                  ? `下一关 ${nextMs.short} 还差 ${remain}★`
                  : "进入礼品地图查看全部资料 →"}
              </span>
            </div>
            <div className={s.starStripSub}>
              点击进入礼品地图：免费领取已解锁资料，也可转发分享加速解锁后续关卡 →
            </div>
          </a>

          <div className={s.actions}>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className={s.btnPrimary}
            >
              ⭐ 点亮 Star
            </a>
            <a
              href={withBase("/guide/#gift-map")}
              target="_blank"
              rel="noreferrer"
              className={s.btnGuide}
            >
              🎁 领资料 &amp; 写简历 →
            </a>
            <button type="button" onClick={close} className={s.btnClose}>
              我知道了，先体验
            </button>
          </div>
        </div>

        <div className={s.hazardStripe} aria-hidden="true" />
      </div>
    </div>
  );
}
