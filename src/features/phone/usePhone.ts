"use client";

import { useSyncExternalStore } from "react";

/** Phones (narrower than a tablet) get the phone layout; tablets and computers keep the desktop one. */
export const PHONE_QUERY = "(max-width: 767px)";

const subscribe = (onChange: () => void) => {
  const mq = window.matchMedia(PHONE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
};

const snapshot = () => window.matchMedia(PHONE_QUERY).matches;

/** True on a phone-sized screen. False on the server. */
export const usePhone = (): boolean => useSyncExternalStore(subscribe, snapshot, () => false);
