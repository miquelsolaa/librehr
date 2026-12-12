import * as React from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { BrandClearSpace } from "./brand/brand-clear-space.js";
import { BrandIcons } from "./brand/brand-icons.js";
import { BrandMarks } from "./brand/brand-marks.js";
import { BrandPalette } from "./brand/brand-palette.js";
import { BrandRules } from "./brand/brand-rules.js";

const BrandPage: React.FC = () => {
  return (
    <div className="space-y-16 p-8 font-sans max-w-5xl mx-auto text-slate-800 dark:text-slate-100">
      {/* Header */}
      <div className="border-b border-slate-200 dark:border-slate-800 pb-8">
        <span className="text-xs font-semibold tracking-wider text-emerald-700 dark:text-emerald-400 uppercase">
          LibreHR Design System
        </span>
        <h1 className="text-4xl font-extrabold tracking-tight mt-2 text-slate-900 dark:text-white">
          Brand Identity &amp; Guidelines
        </h1>
        <p className="mt-3 text-lg text-slate-600 dark:text-slate-400">
          The visual identity of LibreHR is built on &ldquo;L&rsquo;Arc&rdquo;
          (The Open Meridian &amp; Radiant Hearth). It conveys human warmth,
          transparency, continuous presence, and craftsmanship.
        </p>
      </div>

      <BrandMarks />

      <BrandClearSpace />

      <BrandPalette />

      <BrandRules />

      <BrandIcons />
    </div>
  );
};

const meta: Meta<typeof BrandPage> = {
  title: "Brand/Identity",
  component: BrandPage,
  parameters: {
    layout: "fullscreen",
  },
};

export default meta;
type Story = StoryObj<typeof BrandPage>;

export const Guidelines: Story = {};
