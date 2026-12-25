export const HINT_SCROLL_THRESHOLD = 80;
export const HINT_IDLE_DELAY_MS = 4500;
export const DESKTOP_RAIL_MEDIA_QUERY = '(min-width: 1241px)';

export function computeScrollProgress(
	scrollY: number,
	viewportHeight: number,
	docHeight: number,
): number {
	const maxScroll = docHeight - viewportHeight;
	if (maxScroll <= 0) return 0;
	return Math.min(100, Math.max(0, (scrollY / maxScroll) * 100));
}

export function computeActiveSectionIndex(
	sectionTops: ReadonlyArray<number | null>,
	scrollY: number,
	viewportHeight: number,
	docHeight: number,
): number {
	const lastIndex = sectionTops.length - 1;
	if (lastIndex < 0) return 0;
	if (scrollY + viewportHeight >= docHeight - 40) {
		return lastIndex;
	}

	const activationLine = viewportHeight * 0.45;
	let activeIndex = 0;
	sectionTops.forEach((top, index) => {
		if (top !== null && top <= activationLine) {
			activeIndex = index;
		}
	});
	return activeIndex;
}

export function getScrollBehavior(prefersReducedMotion: boolean): ScrollBehavior {
	return prefersReducedMotion ? 'auto' : 'smooth';
}

export interface IdleHintControllerOptions {
	getScrollY: () => number;
	isDesktop: () => boolean;
	onShow: () => void;
	onHide: () => void;
	threshold?: number;
	delayMs?: number;
}

export interface IdleHintController {
	start: () => void;
	handleScroll: (scrollY: number) => void;
	dismiss: () => void;
	cleanup: () => void;
	isVisible: () => boolean;
	isDismissed: () => boolean;
}

export function createIdleHintController(
	options: IdleHintControllerOptions,
): IdleHintController {
	const {
		getScrollY,
		isDesktop,
		onShow,
		onHide,
		threshold = HINT_SCROLL_THRESHOLD,
		delayMs = HINT_IDLE_DELAY_MS,
	} = options;

	let timerId: ReturnType<typeof setTimeout> | null = null;
	let dismissed = false;
	let visible = false;

	const clearTimer = () => {
		if (timerId !== null) {
			clearTimeout(timerId);
			timerId = null;
		}
	};

	const dismiss = () => {
		dismissed = true;
		clearTimer();
		if (visible) {
			visible = false;
		}
		onHide();
	};

	const cleanup = () => {
		clearTimer();
	};

	const handleScroll = (scrollY: number) => {
		if (scrollY >= threshold) {
			dismiss();
		}
	};

	const start = () => {
		clearTimer();
		if (dismissed) return;
		if (getScrollY() >= threshold) {
			dismiss();
			return;
		}
		timerId = setTimeout(() => {
			timerId = null;
			if (dismissed || !isDesktop()) return;
			if (getScrollY() >= threshold) return;
			visible = true;
			onShow();
		}, delayMs);
	};

	return {
		start,
		handleScroll,
		dismiss,
		cleanup,
		isVisible: () => visible,
		isDismissed: () => dismissed,
	};
}
