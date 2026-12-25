import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	DESKTOP_RAIL_MEDIA_QUERY,
	HINT_IDLE_DELAY_MS,
	HINT_SCROLL_THRESHOLD,
	computeActiveSectionIndex,
	computeScrollProgress,
	createIdleHintController,
	getScrollBehavior,
} from '../src/lib/scroll-nav';

describe('scroll-nav helpers', () => {
	describe('constants', () => {
		it('keeps the desktop rail query aligned with the CSS 1240px breakpoint', () => {
			expect(DESKTOP_RAIL_MEDIA_QUERY).toBe('(min-width: 1241px)');
			expect(HINT_SCROLL_THRESHOLD).toBe(80);
			expect(HINT_IDLE_DELAY_MS).toBe(4500);
		});
	});

	describe('computeScrollProgress', () => {
		it('computes 0%, intermediate, and 100% progress values accurately', () => {
			expect(computeScrollProgress(0, 900, 3600)).toBe(0);
			expect(computeScrollProgress(1350, 900, 3600)).toBe(50);
			expect(computeScrollProgress(2700, 900, 3600)).toBe(100);
		});

		it('clamps negative scroll and overscroll past document end', () => {
			expect(computeScrollProgress(-120, 900, 3600)).toBe(0);
			expect(computeScrollProgress(5000, 900, 3600)).toBe(100);
		});

		it('returns 0 for non-scrollable pages', () => {
			expect(computeScrollProgress(0, 900, 900)).toBe(0);
			expect(computeScrollProgress(200, 1200, 800)).toBe(0);
		});
	});

	describe('computeActiveSectionIndex', () => {
		it('returns 0 when section list is empty', () => {
			expect(computeActiveSectionIndex([], 0, 900, 3000)).toBe(0);
		});

		it('selects the last section whose top crosses 45% of the viewport height', () => {
			const viewportHeight = 900; // activationLine = 405
			expect(computeActiveSectionIndex([0, 750, 1600, 2400], 0, viewportHeight, 3600)).toBe(0);
			expect(computeActiveSectionIndex([-600, 405, 1100, 2000], 600, viewportHeight, 3600)).toBe(1);
			expect(computeActiveSectionIndex([-1200, -400, 300, 1100], 1200, viewportHeight, 3600)).toBe(2);
			expect(computeActiveSectionIndex([-2000, -1200, -500, 200], 2000, viewportHeight, 3600)).toBe(3);
		});

		it('forces the last section active when scrolled within 40px of the bottom', () => {
			expect(computeActiveSectionIndex([-2000, -1200, -500, 700], 2660, 900, 3600)).toBe(3);
			expect(computeActiveSectionIndex([-2000, -1200, -500, 700], 2659, 900, 3600)).toBe(2);
		});

		it('skips missing (null) sections without shifting indices', () => {
			expect(computeActiveSectionIndex([0, null, 200, 900], 800, 900, 3600)).toBe(2);
			expect(computeActiveSectionIndex([null, null, null, null], 0, 900, 3600)).toBe(0);
		});
	});

	describe('getScrollBehavior', () => {
		it('uses auto when reduced motion is preferred and smooth otherwise', () => {
			expect(getScrollBehavior(true)).toBe('auto');
			expect(getScrollBehavior(false)).toBe('smooth');
		});
	});

	describe('createIdleHintController', () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('stays hidden initially and reveals after 4500ms idle near top on desktop', () => {
			const onShow = vi.fn();
			const onHide = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => 0,
				isDesktop: () => true,
				onShow,
				onHide,
			});

			controller.start();
			expect(controller.isVisible()).toBe(false);
			expect(onShow).not.toHaveBeenCalled();

			vi.advanceTimersByTime(4499);
			expect(controller.isVisible()).toBe(false);
			expect(onShow).not.toHaveBeenCalled();

			vi.advanceTimersByTime(1);
			expect(controller.isVisible()).toBe(true);
			expect(onShow).toHaveBeenCalledTimes(1);
		});

		it('does not reveal on narrow/non-desktop viewports', () => {
			const onShow = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => 0,
				isDesktop: () => false,
				onShow,
				onHide: vi.fn(),
			});

			controller.start();
			vi.advanceTimersByTime(5000);
			expect(controller.isVisible()).toBe(false);
			expect(onShow).not.toHaveBeenCalled();
		});

		it('does not reveal if the user is already scrolled past threshold at start', () => {
			const onShow = vi.fn();
			const onHide = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => 80,
				isDesktop: () => true,
				onShow,
				onHide,
			});

			controller.start();
			vi.advanceTimersByTime(5000);
			expect(controller.isDismissed()).toBe(true);
			expect(controller.isVisible()).toBe(false);
			expect(onShow).not.toHaveBeenCalled();
			expect(onHide).toHaveBeenCalledTimes(1);
		});

		it('cancels the pending timer and permanently dismisses on scroll past threshold', () => {
			let scrollY = 0;
			const onShow = vi.fn();
			const onHide = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => scrollY,
				isDesktop: () => true,
				onShow,
				onHide,
			});

			controller.start();
			vi.advanceTimersByTime(1000);

			scrollY = 120;
			controller.handleScroll(scrollY);
			expect(controller.isDismissed()).toBe(true);
			expect(onHide).toHaveBeenCalledTimes(1);

			// Scroll back to top and wait past idle delay
			scrollY = 0;
			controller.start();
			vi.advanceTimersByTime(10000);
			expect(controller.isVisible()).toBe(false);
			expect(onShow).not.toHaveBeenCalled();
		});

		it('hides immediately and permanently when scrolling past threshold after reveal', () => {
			let scrollY = 0;
			const onShow = vi.fn();
			const onHide = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => scrollY,
				isDesktop: () => true,
				onShow,
				onHide,
			});

			controller.start();
			vi.advanceTimersByTime(4500);
			expect(controller.isVisible()).toBe(true);
			expect(onShow).toHaveBeenCalledTimes(1);

			scrollY = 80;
			controller.handleScroll(scrollY);
			expect(controller.isVisible()).toBe(false);
			expect(controller.isDismissed()).toBe(true);
			expect(onHide).toHaveBeenCalledTimes(1);

			scrollY = 0;
			controller.start();
			vi.advanceTimersByTime(5000);
			expect(controller.isVisible()).toBe(false);
			expect(onShow).toHaveBeenCalledTimes(1);
		});

		it('dismisses permanently when dismiss() is called (dot click or last section)', () => {
			const onShow = vi.fn();
			const onHide = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => 0,
				isDesktop: () => true,
				onShow,
				onHide,
			});

			controller.start();
			controller.dismiss();
			vi.advanceTimersByTime(5000);

			expect(controller.isDismissed()).toBe(true);
			expect(controller.isVisible()).toBe(false);
			expect(onShow).not.toHaveBeenCalled();
			expect(onHide).toHaveBeenCalledTimes(1);
		});

		it('clears the pending timer on cleanup() without firing onShow', () => {
			const onShow = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => 0,
				isDesktop: () => true,
				onShow,
				onHide: vi.fn(),
			});

			controller.start();
			vi.advanceTimersByTime(2000);
			controller.cleanup();
			vi.advanceTimersByTime(5000);

			expect(onShow).not.toHaveBeenCalled();
			expect(controller.isVisible()).toBe(false);
		});

		it('replaces any prior timer when start() is called multiple times', () => {
			const onShow = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => 0,
				isDesktop: () => true,
				onShow,
				onHide: vi.fn(),
			});

			controller.start();
			vi.advanceTimersByTime(3000);
			controller.start();
			vi.advanceTimersByTime(3000);
			expect(onShow).not.toHaveBeenCalled();

			vi.advanceTimersByTime(1500);
			expect(onShow).toHaveBeenCalledTimes(1);
		});

		it('does not show if scrolled past threshold right before the timer fires even without handleScroll', () => {
			let scrollY = 0;
			const onShow = vi.fn();
			const controller = createIdleHintController({
				getScrollY: () => scrollY,
				isDesktop: () => true,
				onShow,
				onHide: vi.fn(),
			});

			controller.start();
			scrollY = 90;
			vi.advanceTimersByTime(4500);

			expect(controller.isVisible()).toBe(false);
			expect(onShow).not.toHaveBeenCalled();
		});
	});
});
