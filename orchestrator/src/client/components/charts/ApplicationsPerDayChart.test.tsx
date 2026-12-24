/**
 * ApplicationsPerDayChart Edge Case Tests
 * Tests real-world edge cases and data transformation logic
 */

import { render, screen } from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationsPerDayChart } from "./ApplicationsPerDayChart";

// Mock UI components
vi.mock("@/components/ui/card", () => ({
  Card: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="card">{children}</div>
  ),
  CardContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="card-content">{children}</div>
  ),
  CardHeader: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="card-header">{children}</div>
  ),
  CardTitle: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="card-title">{children}</div>
  ),
  CardDescription: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="card-description">{children}</div>
  ),
}));

vi.mock("@/components/ui/chart", () => ({
  ChartContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="chart-container">{children}</div>
  ),
  ChartTooltip: ({ content }: { content: React.ReactNode }) => content,
  ChartTooltipContent: ({
    labelFormatter,
  }: {
    labelFormatter: (date: string) => string;
  }) => <div data-testid="chart-tooltip">{labelFormatter("2025-01-15")}</div>,
}));

vi.mock("recharts", () => ({
  BarChart: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="bar-chart">{children}</div>
  ),
  Bar: () => <div data-testid="bar">Bar</div>,
  CartesianGrid: () => <div data-testid="cartesian-grid">Grid</div>,
  XAxis: ({ tickFormatter }: { tickFormatter: (date: string) => string }) => (
    <div data-testid="x-axis">{tickFormatter("2025-01-15")}</div>
  ),
}));

vi.mock("lucide-react", () => ({
  TrendingUp: () => <div data-testid="trending-up">TrendingUp</div>,
  TrendingDown: () => <div data-testid="trending-down">TrendingDown</div>,
}));

describe("ApplicationsPerDayChart - Edge Cases", () => {
  const mockDate = new Date(2025, 0, 15, 12);
  const januaryMidnight = (day: number) => new Date(2025, 0, day).toISOString();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(mockDate);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the calendar day on the axis and in the tooltip", () => {
    render(
      <ApplicationsPerDayChart
        appliedAt={[januaryMidnight(15)]}
        isLoading={false}
        error={null}
        daysToShow={1}
      />,
    );

    expect(screen.getByTestId("x-axis")).toHaveTextContent("15 Jan");
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent(
      "15 Jan 2025",
    );
  });

  describe("Empty and Null Data", () => {
    it("handles empty appliedAt array - shows zero total and average", () => {
      render(
        <ApplicationsPerDayChart
          appliedAt={[]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText("0.0")).toBeInTheDocument();
      expect(screen.getByText(/Last 7 days · 0 total/)).toBeInTheDocument();
    });

    it("handles appliedAt with all null values - filters out nulls correctly", () => {
      render(
        <ApplicationsPerDayChart
          appliedAt={[null, null, null]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText("0.0")).toBeInTheDocument();
      expect(screen.getByText(/Last 7 days · 0 total/)).toBeInTheDocument();
    });

    it("handles mixed null and valid dates - counts only valid dates", () => {
      const today = mockDate.toISOString();
      render(
        <ApplicationsPerDayChart
          appliedAt={[null, today, null, today, today]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText(/Last 7 days · 3 total/)).toBeInTheDocument();
    });
  });

  describe("Invalid Date Handling", () => {
    it("filters out invalid date strings", () => {
      const today = mockDate.toISOString();
      render(
        <ApplicationsPerDayChart
          appliedAt={["invalid-date", today, "", "not-a-date", today]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText(/Last 7 days · 2 total/)).toBeInTheDocument();
    });

    it("handles malformed ISO dates gracefully", () => {
      const today = mockDate.toISOString();
      render(
        <ApplicationsPerDayChart
          appliedAt={["2025-13-45", today, "2025-01-00", today]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText(/Last 7 days · 2 total/)).toBeInTheDocument();
    });
  });

  describe("Date Range Filtering", () => {
    it("filters out dates before the start of range", () => {
      const today = mockDate.toISOString();
      const oldDate = januaryMidnight(1); // Before 7-day window
      render(
        <ApplicationsPerDayChart
          appliedAt={[oldDate, today, today]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText(/Last 7 days · 2 total/)).toBeInTheDocument();
    });

    it("filters out dates after the end of range (future dates)", () => {
      const today = mockDate.toISOString();
      const futureDate = januaryMidnight(20); // After today
      render(
        <ApplicationsPerDayChart
          appliedAt={[today, futureDate, today]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText(/Last 7 days · 2 total/)).toBeInTheDocument();
    });

    it("handles single day range (daysToShow=1)", () => {
      const today = mockDate.toISOString();
      const yesterday = januaryMidnight(14);
      render(
        <ApplicationsPerDayChart
          appliedAt={[today, yesterday, today]}
          isLoading={false}
          error={null}
          daysToShow={1}
        />,
      );

      expect(screen.getByText(/Last 1 days · 2 total/)).toBeInTheDocument();
    });
  });

  describe("Trend Calculation Edge Cases", () => {
    it("shows neutral trend when first half average is 0 and second half is also 0", () => {
      // All zeros - no trend indicator should show
      render(
        <ApplicationsPerDayChart
          appliedAt={[]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.queryByTestId("trending-up")).not.toBeInTheDocument();
      expect(screen.queryByTestId("trending-down")).not.toBeInTheDocument();
    });

    it("shows up trend when first half is 0 but second half has activity", () => {
      const dates = [
        januaryMidnight(15), // Today (second half)
        januaryMidnight(15),
        januaryMidnight(15),
      ];
      render(
        <ApplicationsPerDayChart
          appliedAt={dates}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByTestId("trending-up")).toBeInTheDocument();
    });

    it("calculates trend percentage correctly for positive trend", () => {
      const dates = [
        januaryMidnight(9), // First half
        januaryMidnight(15), // Second half
        januaryMidnight(15),
        januaryMidnight(15),
      ];
      render(
        <ApplicationsPerDayChart
          appliedAt={dates}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByTestId("trending-up")).toBeInTheDocument();
    });

    it("shows down trend for significant negative trend", () => {
      // First half: high activity, Second half: low activity
      const dates = [
        januaryMidnight(9), // First half - 3 apps
        januaryMidnight(9),
        januaryMidnight(9),
        januaryMidnight(15), // Second half - 1 app
      ];
      render(
        <ApplicationsPerDayChart
          appliedAt={dates}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByTestId("trending-down")).toBeInTheDocument();
    });
  });

  describe("Loading and Error States", () => {
    it("shows loading state description", () => {
      render(
        <ApplicationsPerDayChart
          appliedAt={[]}
          isLoading={true}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText("Loading applied jobs...")).toBeInTheDocument();
    });

    it("displays error message when error prop is set", () => {
      render(
        <ApplicationsPerDayChart
          appliedAt={[]}
          isLoading={false}
          error="Failed to load application data"
          daysToShow={7}
        />,
      );

      expect(
        screen.getByText("Failed to load application data"),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("chart-container")).not.toBeInTheDocument();
    });

    it("renders chart when no error", () => {
      render(
        <ApplicationsPerDayChart
          appliedAt={[]}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByTestId("chart-container")).toBeInTheDocument();
    });
  });

  describe("Large Data Stress Tests", () => {
    it("handles large number of applications efficiently", () => {
      const today = mockDate.toISOString();
      const largeData = Array(1000).fill(today);

      render(
        <ApplicationsPerDayChart
          appliedAt={largeData}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText(/Last 7 days · 1,000 total/)).toBeInTheDocument();
      expect(screen.getByText("142.9")).toBeInTheDocument(); // 1000/7
    });

    it("handles applications spread across different days in range", () => {
      const dates = [
        januaryMidnight(9),
        januaryMidnight(10),
        januaryMidnight(10),
        januaryMidnight(11),
        januaryMidnight(11),
        januaryMidnight(11),
        januaryMidnight(15),
      ];
      render(
        <ApplicationsPerDayChart
          appliedAt={dates}
          isLoading={false}
          error={null}
          daysToShow={7}
        />,
      );

      expect(screen.getByText(/Last 7 days · 7 total/)).toBeInTheDocument();
      expect(screen.getByText("1.0")).toBeInTheDocument(); // 7/7
    });
  });
});
