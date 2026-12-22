"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

import OnboardingModal from "@/components/OnboardingModal";
import DemoNoticeModal from "@/components/DemoNoticeModal";
import CoderAgentFloat from "@/components/CoderAgentFloat";
import { FeedbackProvider, useFeedback } from "@/components/FeedbackProvider";
import { ToastProvider } from "@/components/Toast";
import { IconChart, IconChat, IconHistory, IconMic, IconReport, IconSliders, IconTarget, IconUpload, IconWaveform, Logo } from "@/components/ui";
import { ApiError, api, clearToken, getToken } from "@/lib/api";
import { DEMO_MODE, withBase } from "@/lib/demo";
import { loadRememberedLogin } from "@/lib/auth-storage";
import s from "./Workspace.module.css";

type NavItem = { href: string; label: string; icon: ReactNode; badge?: string };

const NAV: NavItem[] = [
  { href: "/dashboard", label: "工作台", icon: <IconTarget className="h-4.5 w-4.5" /> },
  { href: "/interview/new", label: "开始面试", icon: <IconMic className="h-4.5 w-4.5" /> },
  { href: "/minutes", label: "实战复盘", icon: <IconWaveform className="h-4.5 w-4.5" />, badge: "闪记" },
  { href: "/resume/upload", label: "简历管理", icon: <IconUpload className="h-4.5 w-4.5" /> },
  { href: "/history", label: "面试记录", icon: <IconHistory className="h-4.5 w-4.5" /> },
  { href: "/growth", label: "成长档案", icon: <IconChart className="h-4.5 w-4.5" /> },
  { href: "/feishu", label: "飞书面试", icon: <IconChat className="h-4.5 w-4.5" /> },
  { href: "/settings", label: "模型设置", icon: <IconSliders className="h-4.5 w-4.5" /> },
  { href: "/usage", label: "用量查询", icon: <IconReport className="h-4.5 w-4.5" /> },
];

function isNavActive(pathname: string, href: string) {
  if (href === "/dashboard") return pathname === "/dashboard";
  if (href === "/resume/upload") return pathname.startsWith("/resume");
  if (href === "/history") return pathname.startsWith("/history");
  return pathname.startsWith(href);
}

const SIDE_NAV = NAV;

function usernameOf(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem("username");
  } catch {
    return null;
  }
}

function isAdminOf(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem("is_admin") === "1";
  } catch {
    return false;
  }
}

function IconMail({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6M3 17l6.5-5M21 17l-6.5-5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SidebarFeedbackButton() {
  const { openContact } = useFeedback();
  return (
    <button
      type="button"
      onClick={openContact}
      className={s.navItem}
    >
      <IconMail className="h-4.5 w-4.5" />
      意见反馈
    </button>
  );
}

const DEMO_QUICK_LINKS = [
  { href: "/dashboard", label: "工作台" },
  { href: "/interview/1", label: "项目深挖" },
  { href: "/interview/3", label: "手撕算法" },
  { href: "/minutes", label: "实战复盘" },
  { href: "/report/2", label: "能力报告" },
];

function DemoBanner({ onOpenNotice }: { onOpenNotice: () => void }) {
  const pathname = usePathname();

  return (
    <div className="shrink-0 border-b border-amber-300/90 bg-amber-50/95 px-4 py-2 text-xs text-amber-950">
      <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenNotice}
            title="查看预览模式说明"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-400/90 bg-amber-300/80 px-1.5 py-0.5 text-[11px] font-bold text-zinc-900 transition hover:bg-amber-300"
          >
            <span aria-hidden="true">⚠</span>
            预览模式
          </button>
          <span className="font-medium text-amber-950">
            预览模式：后端未开启，部分功能不可用 ·
          </span>
          <a
            href="https://github.com/nickhuuu/OfferBuddy"
            target="_blank"
            rel="noreferrer"
            className="font-bold text-blue-700 underline underline-offset-2 hover:text-blue-800"
          >
            查看完整版
          </a>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[11.5px] font-semibold text-amber-900">
            点击按钮快速体验：
          </span>
          {DEMO_QUICK_LINKS.map((item) => {
            const active = pathname === item.href || pathname === `${item.href}/`;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`inline-flex items-center rounded-md border px-2.5 py-1 text-[11.5px] font-semibold shadow-xs transition ${
                  active
                    ? "border-blue-700 bg-blue-600 text-white"
                    : "border-blue-300 bg-white text-blue-700 hover:border-blue-600 hover:bg-blue-600 hover:text-white"
                }`}
              >
                {item.label}
              </Link>
            );
          })}
          <a
            href={withBase("/guide/#gift-map")}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-green-400 bg-green-200 px-2.5 py-1 text-[11.5px] font-bold text-blue-700 shadow-xs transition hover:bg-green-300"
          >
            <span aria-hidden="true">🎁</span>
            领求职资料
          </a>
          <a
            href={withBase("/guide/")}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-fuchsia-300/80 bg-gradient-to-r from-indigo-600 via-violet-600 to-fuchsia-600 px-2.5 py-1 text-[11.5px] font-bold text-white shadow-xs transition hover:brightness-110"
          >
            <span aria-hidden="true" className="text-amber-200">★</span>
            如何写到简历
          </a>
        </div>
      </div>
    </div>
  );
}

function AppShellInner({
  children,
  onOpenNotice,
}: {
  children: ReactNode;
  onOpenNotice: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { openContact } = useFeedback();
  const [username, setUsername] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    if (pathname === "/" || pathname === "/login" || pathname === "/register") return;
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    let active = true;
    const token = getToken();
    api<{ username: string; is_admin?: boolean }>("/api/auth/me")
      .then((me) => {
        if (!active || getToken() !== token) return;
        localStorage.setItem("username", me.username);
        localStorage.setItem("is_admin", me.is_admin ? "1" : "0");
        setUsername(me.username);
        setIsAdmin(Boolean(me.is_admin));
      })
      .catch((err) => {
        if (!active || getToken() !== token || !(err instanceof ApiError) || ![401, 403].includes(err.status)) return;
        clearToken();
        localStorage.removeItem("username");
        localStorage.removeItem("is_admin");
        router.replace("/login");
      });
    return () => { active = false; };
  }, [router, pathname]);

  function logout() {
    clearToken();
    localStorage.removeItem("username");
    localStorage.removeItem("is_admin");
    router.replace("/");
  }

  const navItems = NAV;

  return (
    <div className={`app-canvas ${s.shell}`}>
        <div className={s.mobileHeader}>
          <Link href="/dashboard">
            <Logo size="sm" />
          </Link>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={openContact}
              className={s.accountAction}
              aria-label="意见反馈"
            >
              <IconMail className="h-5 w-5" />
            </button>
            <button type="button" onClick={logout} className={s.accountAction}>
              退出
            </button>
          </div>
        </div>

        <aside className={s.sidebar}>
          <div className={s.sidebarBrand}>
            <Link href="/dashboard">
              <Logo size="sm" />
            </Link>
          </div>
          <nav aria-label="主导航" className="mt-7 flex flex-col gap-1">
            {SIDE_NAV.map((item) => {
              const active = isNavActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={s.navItem}
                >
                  {item.icon}
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.badge ? <span className={s.navBadge}>{item.badge}</span> : null}
                </Link>
              );
            })}
            <SidebarFeedbackButton />
          </nav>
          <div className={s.account}>
            <div className="flex items-center gap-2.5 rounded-xl border border-blue-100/80 bg-blue-50/45 px-2.5 py-2">
              <div className={s.avatar}>
                {(username ?? "?")[0]?.toUpperCase()}
              </div>
              <span className="min-w-0 truncate text-sm font-semibold text-slate-800">{username ?? "…"}</span>
            </div>
            {isAdmin ? (
              <Link
                href="/admin"
                className={s.accountAction}
              >
                进入运维后台 →
              </Link>
            ) : null}
            <button
              type="button"
              onClick={logout}
              className={s.accountAction}
            >
              退出登录
            </button>
          </div>
        </aside>

        <nav aria-label="移动端导航" className={s.mobileNavigation}>
          {navItems.slice(0, 5).map((item) => {
            const active = isNavActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={s.mobileItem}
              >
                {item.icon}
                {item.label}
              </Link>
            );
          })}
        </nav>

        <main id="main-content" className={s.main}>
          {DEMO_MODE ? <DemoBanner onOpenNotice={onOpenNotice} /> : null}
          {children}
        </main>
        {!DEMO_MODE ? <OnboardingModal /> : null}
      </div>
  );
}

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [demoNoticeForce, setDemoNoticeForce] = useState(false);

  useEffect(() => {
    // Remove credentials saved by older versions even for already signed-in users.
    loadRememberedLogin();
  }, []);
  const bare =
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/register" ||
    pathname.startsWith("/admin");
  const fullscreen =
    pathname.startsWith("/interview/") &&
    pathname !== "/interview/new" &&
    pathname !== "/interview/new/";

  if (bare || fullscreen) {
    return (
      <ToastProvider>
        <div
          className={
            fullscreen
              ? "flex h-[100dvh] min-h-0 flex-col overflow-hidden"
              : "flex h-full min-h-0 flex-1 flex-col"
          }
        >
          {DEMO_MODE ? <DemoBanner onOpenNotice={() => setDemoNoticeForce(true)} /> : null}
          {children}
        </div>
        {DEMO_MODE ? (
          <>
            <DemoNoticeModal
              forceOpen={demoNoticeForce}
              onForceClose={() => setDemoNoticeForce(false)}
            />
            <CoderAgentFloat />
          </>
        ) : null}
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
      <FeedbackProvider>
        <AppShellInner onOpenNotice={() => setDemoNoticeForce(true)}>{children}</AppShellInner>
        {DEMO_MODE ? (
          <>
            <DemoNoticeModal
              forceOpen={demoNoticeForce}
              onForceClose={() => setDemoNoticeForce(false)}
            />
            <CoderAgentFloat />
          </>
        ) : null}
      </FeedbackProvider>
    </ToastProvider>
  );
}
