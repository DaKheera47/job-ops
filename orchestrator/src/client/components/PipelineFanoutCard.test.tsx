import type { PipelineFanoutProgress } from "@shared/types";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PipelineFanoutCard } from "./PipelineFanoutCard";

const fanout: PipelineFanoutProgress = {
  termCount: 5,
  locationCount: 2,
  sourceCount: 3,
  locations: ["Manchester", "London"],
  sources: ["linkedin", "indeed", "glassdoor"],
  total: 15,
  capacity: 3,
  results: 20,
  unique: 12,
  roles: ["One", "Two", "Three", "Four", "Five"].map((role) => ({
    role,
    complete: 1,
    running: 1,
    queued: 1,
    check: 0,
  })),
};

describe("PipelineFanoutCard", () => {
  it("shows the latest reported activity beneath a stable heading", () => {
    render(
      <PipelineFanoutCard
        fanout={fanout}
        elapsedSeconds={134}
        activity="JobSpy: term 1/2 (Frontend Engineer)"
        solvingExtractor={null}
        onSolveChallenge={vi.fn()}
      />,
    );

    expect(screen.getByText("Searching jobs")).toBeInTheDocument();
    expect(
      screen.getByText("Latest activity:").parentElement,
    ).toHaveTextContent("JobSpy: term 1/2 (Frontend Engineer)");
    expect(screen.getByText("15")).toBeInTheDocument();
  });

  it("keeps active roles visible and groups queued and done roles", () => {
    render(
      <PipelineFanoutCard
        fanout={{
          ...fanout,
          roles: [
            { role: "Active", complete: 1, running: 1, queued: 1, check: 0 },
            { role: "Queued", complete: 0, running: 0, queued: 3, check: 0 },
            { role: "Done", complete: 3, running: 0, queued: 0, check: 0 },
          ],
        }}
        elapsedSeconds={134}
        solvingExtractor={null}
        onSolveChallenge={vi.fn()}
      />,
    );

    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.queryByText("Queued")).toBeNull();
    expect(screen.queryByText("Done")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "1 role queued" }));
    fireEvent.click(screen.getByRole("button", { name: "1 role done" }));

    expect(screen.getByText("Queued")).toBeInTheDocument();
    expect(screen.getByText("Done")).toBeInTheDocument();
  });

  it("delegates browser challenge solving", () => {
    const onSolveChallenge = vi.fn();
    render(
      <PipelineFanoutCard
        fanout={fanout}
        elapsedSeconds={0}
        challenges={[
          {
            extractorId: "gradcracker",
            extractorName: "Gradcracker",
            url: "https://example.com/challenge",
            sources: ["gradcracker"],
          },
        ]}
        solvingExtractor={null}
        onSolveChallenge={onSolveChallenge}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Solve" }));
    expect(onSolveChallenge).toHaveBeenCalledWith("gradcracker");
  });

  it("shows a pending browser check after all searches are complete", () => {
    render(
      <PipelineFanoutCard
        fanout={{
          ...fanout,
          total: 1,
          roles: [
            { role: "Backend", complete: 1, running: 0, queued: 0, check: 0 },
          ],
        }}
        elapsedSeconds={0}
        activity="Hiring Cafe: browser check required"
        challenges={[
          {
            extractorId: "hiringcafe",
            extractorName: "Hiring Cafe",
            url: "https://hiringcafe.com/job/req-1",
            sources: ["hiringcafe"],
          },
        ]}
        solvingExtractor={null}
        onSolveChallenge={vi.fn()}
      />,
    );

    expect(screen.getByText("Browser check needed")).toBeInTheDocument();
    expect(screen.queryByText("Searching jobs")).toBeNull();
    const searchCount = screen.getByText("search complete").parentElement;
    expect(searchCount?.firstElementChild).toHaveTextContent("1");
  });

  it("shows skip for a Hiring Cafe search only after a solve attempt", () => {
    const onSkipChallengeSearch = vi.fn();
    const searchChallenge = {
      extractorId: "hiringcafe",
      extractorName: "Hiring Cafe",
      url: "https://hiringcafe.com/?searchState=%7B%7D",
      sources: ["hiringcafe" as const],
      canSkipSearch: true,
      solveAttempted: false,
    };
    const { rerender } = render(
      <PipelineFanoutCard
        fanout={fanout}
        elapsedSeconds={0}
        challenges={[searchChallenge]}
        solvingExtractor={null}
        onSolveChallenge={vi.fn()}
        onSkipChallengeSearch={onSkipChallengeSearch}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Skip this search" }),
    ).toBeNull();

    rerender(
      <PipelineFanoutCard
        fanout={fanout}
        elapsedSeconds={0}
        challenges={[{ ...searchChallenge, solveAttempted: true }]}
        solvingExtractor={null}
        onSolveChallenge={vi.fn()}
        onSkipChallengeSearch={onSkipChallengeSearch}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Skip this search" }));
    expect(onSkipChallengeSearch).toHaveBeenCalledWith("hiringcafe");
  });

  it("delegates cancelling a challenge source", () => {
    const onCancelChallengeSource = vi.fn();
    render(
      <PipelineFanoutCard
        fanout={fanout}
        elapsedSeconds={0}
        challenges={[
          {
            extractorId: "gradcracker",
            extractorName: "Gradcracker",
            url: "https://example.com/challenge",
            sources: ["gradcracker"],
          },
        ]}
        solvingExtractor={null}
        onSolveChallenge={vi.fn()}
        onCancelChallengeSource={onCancelChallengeSource}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel source" }));
    expect(onCancelChallengeSource).toHaveBeenCalledWith("gradcracker");
  });

  it("keeps cancel source clickable while a solve is in flight", () => {
    render(
      <PipelineFanoutCard
        fanout={fanout}
        elapsedSeconds={0}
        challenges={[
          {
            extractorId: "gradcracker",
            extractorName: "Gradcracker",
            url: "https://example.com/challenge",
            sources: ["gradcracker"],
          },
        ]}
        solvingExtractor="gradcracker"
        onSolveChallenge={vi.fn()}
        onCancelChallengeSource={vi.fn()}
      />,
    );

    const solveButton = screen.getByRole("button", { name: /Solving…/ });
    expect(solveButton).toBeDisabled();
    const cancelButton = screen.getByRole("button", {
      name: "Cancel source",
    });
    expect(cancelButton).toBeEnabled();
  });

  it("hides cancel source when no cancel handler is passed", () => {
    render(
      <PipelineFanoutCard
        fanout={fanout}
        elapsedSeconds={0}
        challenges={[
          {
            extractorId: "gradcracker",
            extractorName: "Gradcracker",
            url: "https://example.com/challenge",
            sources: ["gradcracker"],
          },
        ]}
        solvingExtractor={null}
        onSolveChallenge={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Cancel source" })).toBeNull();
  });

  it("shows cancelling feedback and disables solve while cancelling", () => {
    render(
      <PipelineFanoutCard
        fanout={fanout}
        elapsedSeconds={0}
        challenges={[
          {
            extractorId: "gradcracker",
            extractorName: "Gradcracker",
            url: "https://example.com/challenge",
            sources: ["gradcracker"],
          },
        ]}
        solvingExtractor={null}
        cancellingExtractor="gradcracker"
        onSolveChallenge={vi.fn()}
        onCancelChallengeSource={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: /Cancelling…/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Solve" })).toBeDisabled();
  });

  it("keeps every busy-role status in the responsive row", () => {
    render(
      <PipelineFanoutCard
        fanout={{
          ...fanout,
          roles: [{ ...fanout.roles[0], check: 1 }, ...fanout.roles.slice(1)],
        }}
        elapsedSeconds={0}
        solvingExtractor={null}
        onSolveChallenge={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("progressbar", {
        name: "One: 1 complete, 1 running, 1 need a check, 1 queued",
      }),
    ).toBeInTheDocument();
  });
});
