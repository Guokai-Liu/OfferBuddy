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
  { stage: 1, code: "LV.1", target: 25, short: "八股手册", ready: true, active: true },
  { stage: 2, code: "LV.2", target: 50, short: "81页拆解", ready: true, active: true },
  { stage: 3, code: "LV.3", target: 90, short: "真题精选", ready: true, active: true },
  { stage: 4, code: "LV.4", target: 120, short: "Prompt宝典", ready: true, active: true },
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
  const [tip, setTip] = useState("");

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
  const unlockedCount = unlockedList.length;
  const firstClaimable = unlockedList[0] ?? displayList[0];
  const nextMs = stars === null ? displayList[0] : displayList.find((m) => stars < m.target);

  let railPct = 10;
  if (stars !== null && displayList.length > 1) {
    if (stars >= displayList[displayList.length - 1].target) {
      railPct = 100;
    } else {
      for (let i = 0; i < displayList.length; i++) {
        if (stars <= displayList[i].target) {
          if (i === 0) {
            railPct = Math.round((stars / displayList[0].target) * 18);
          } else {
            const prev = displayList[i - 1].target;
            const seg = 100 / (displayList.length - 1);
            railPct = Math.round((i - 1) * seg + ((stars - prev) / (displayList[i].target - prev)) * seg);
          }
          break;
        }
      }
    }
  }

  return (
    <div
      className={s.backdrop}
      role="dialog"
      aria-modal="true"
      aria-labelledby="demo-notice-title"
      onClick={close}
    >
      <div className={`animate-fade-up ${s.modal}`} onClick={(e) => e.stopPropagation()}>
        <div className={s.topAccent} aria-hidden="true" />

        <div className={s.header}>
          <div className={s.headerText}>
            <h2 id="demo-notice-title" className={s.title}>
              点亮 Star，领取更多实用就业资料
            </h2>
            <p className={s.sub}>
              转发到小红书、抖音或技术群，让更多人看到并加快解锁
            </p>
          </div>
          <button type="button" onClick={close} className={s.closeIcon} aria-label="关闭弹窗">
            ×
          </button>
        </div>

        <div className={s.body}>
          <div className={s.statsRow}>
            <span className={s.statBlue}>{stars === null ? "★ --" : `★ ${stars}`}</span>
            <span className={s.statGreen}>{unlockedCount} / {displayList.length} 可领</span>
          </div>

          <div className={s.trackScroll}>
            <div className={s.track}>
              <div className={s.rail} aria-hidden="true">
                <div className={s.railFill} style={{ width: `${Math.max(4, Math.min(100, railPct))}%` }} />
              </div>

              {displayList.map((m) => {
                const unlocked = stars !== null && stars >= m.target;
                const isNext = !unlocked && nextMs?.stage === m.stage;
                const rem = stars === null ? m.target : Math.max(0, m.target - stars);

                if (unlocked) {
                  return (
                    <a
                      key={m.stage}
                      href={withBase(`/guide/#gift-${m.stage}`)}
                      target="_blank"
                      rel="noreferrer"
                      className={`${s.node} ${s.nodeUnlocked}`}
                      title={`直接领取 ${m.code}`}
                    >
                      <span className={s.nodeTop}>{m.code} · {m.target}★</span>
                      <span className={s.dot}>✓</span>
                      <span className={s.nodeName}>{m.short}</span>
                      <span className={s.pillClaim}>可领取</span>
                    </a>
                  );
                }

                return (
                  <button
                    key={m.stage}
                    type="button"
                    className={`${s.node} ${isNext ? s.nodeNext : ""}`}
                    onClick={() => setTip(`${m.code} 还差 ${rem}★，点 Star 或分享到小红书/技术群可加快解锁`)}
                  >
                    <span className={s.nodeTop}>{m.code} · {m.target}★</span>
                    <span className={s.dot}>{isNext ? "★" : "·"}</span>
                    <span className={s.nodeName}>{m.short}</span>
                    <span className={s.pillLock}>差 {rem}★</span>
                  </button>
                );
              })}
            </div>
          </div>

          {tip ? <p className={s.tipText}>{tip}</p> : null}

          <div className={s.actions}>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className={s.btnStar}>
              ⭐ 去 GitHub 点 Star
            </a>
            <a
              href={withBase(`/guide/#gift-${firstClaimable.stage}`)}
              target="_blank"
              rel="noreferrer"
              className={s.btnClaim}
            >
              直接领取 {firstClaimable.code}
            </a>
            <button type="button" onClick={close} className={s.btnEnter}>
              先体验 Demo（仅前端交互预览）
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
