import { calculateScore, highlightText } from './search-utils';

export { calculateScore, escapeRegExp, highlightText } from './search-utils';

let searchIndex: any[] | null = null;
let modalOpen = false;
let activeIndex = -1;
let resultItems: HTMLElement[] = [];
let lastActiveElement: HTMLElement | null = null;
let initialized = false;

let modal: HTMLElement | null = null;
let container: HTMLElement | null = null;
let input: HTMLInputElement | null = null;
let closeBtn: HTMLElement | null = null;
let suggestions: HTMLElement | null = null;
let resultsContainer: HTMLElement | null = null;
let emptyState: HTMLElement | null = null;
let queryDisplay: HTMLElement | null = null;

async function loadSearchIndex() {
	if (searchIndex) return;
	try {
		const res = await fetch('/search-index.json');
		if (!res.ok) throw new Error('Failed to fetch search index');
		searchIndex = await res.json();
	} catch (err) {
		console.error('Error loading search index:', err);
	}
}

interface SearchMatch {
	item: any;
	score: number;
}

interface ModalOpenElements {
	modal: HTMLElement;
	input: HTMLInputElement;
}

interface SearchViewElements {
	resultsContainer: HTMLElement;
	suggestions: HTMLElement;
	emptyState: HTMLElement;
	queryDisplay: HTMLElement;
}

function getOpenModalTargets(): ModalOpenElements | null {
	if (modalOpen) return null;
	if (!modal) return null;
	if (!input) return null;
	return { modal, input };
}

function openModal(triggerElement: HTMLElement | null = null) {
	const targets = getOpenModalTargets();
	if (!targets) return;

	lastActiveElement = triggerElement || (document.activeElement as HTMLElement);
	targets.modal.classList.add('open');
	targets.modal.setAttribute('aria-hidden', 'false');
	document.body.style.overflow = 'hidden';
	modalOpen = true;

	setTimeout(() => {
		targets.input.focus();
	}, 50);

	loadSearchIndex();
}

function closeModal() {
	if (!modalOpen) return;
	if (!modal) return;

	modal.classList.remove('open');
	modal.setAttribute('aria-hidden', 'true');
	document.body.style.overflow = '';
	modalOpen = false;
	activeIndex = -1;

	if (input) {
		input.value = '';
		performSearch('');
	}

	lastActiveElement?.focus();
}

function getSearchViewElements(): SearchViewElements | null {
	if (!searchIndex) return null;
	if (!resultsContainer) return null;
	if (!suggestions) return null;
	if (!emptyState) return null;
	if (!queryDisplay) return null;
	return { resultsContainer, suggestions, emptyState, queryDisplay };
}

function rankSearchMatches(cleanQuery: string): SearchMatch[] {
	if (!searchIndex) return [];
	return searchIndex
		.map((item) => ({ item, score: calculateScore(item, cleanQuery) }))
		.filter((match) => match.score > 0)
		.sort((a, b) => b.score - a.score);
}

function resetSearchState(elements: SearchViewElements, showSuggestions: boolean, rawQuery = '') {
	elements.suggestions.style.display = showSuggestions ? 'block' : 'none';
	elements.resultsContainer.style.display = 'none';
	if (showSuggestions) {
		elements.emptyState.style.display = 'none';
	} else {
		elements.queryDisplay.textContent = rawQuery;
		elements.emptyState.style.display = 'flex';
	}
	activeIndex = -1;
	resultItems = [];
}

interface RenderMatchArgs {
	match: SearchMatch;
	query: string;
}

interface RenderSectionArgs {
	title: string;
	count: number;
	itemsHtml: string;
}

function formatResultDate(rawDate: unknown): string {
	if (!rawDate) return '';
	return new Date(String(rawDate)).toLocaleDateString(undefined, {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
	});
}

function renderBlogItem({ match, query }: RenderMatchArgs): string {
	const dateStr = formatResultDate(match.item.date);
	return `
		<li>
			<a href="${match.item.url}" class="result-card" data-search-item>
				<div class="result-card-header">
					<span class="result-title">${highlightText(match.item.title, query)}</span>
					${dateStr ? `<span class="result-date">${dateStr}</span>` : ''}
				</div>
				<p class="result-desc">${highlightText(match.item.description, query)}</p>
			</a>
		</li>
	`;
}

function renderProjectTags(rawTags: unknown): string {
	if (!Array.isArray(rawTags)) return '';
	const tagsHtml = rawTags
		.slice(0, 3)
		.map((t: string) => `<span class="result-tag">${t}</span>`)
		.join('');
	return tagsHtml ? `<div class="result-tags">${tagsHtml}</div>` : '';
}

function renderProjectItem({ match, query }: RenderMatchArgs): string {
	return `
		<li>
			<a href="${match.item.url}" class="result-card" data-search-item>
				<div class="result-card-header">
					<span class="result-title">${highlightText(match.item.title, query)}</span>
					<span class="result-badge">Project</span>
				</div>
				<p class="result-desc">${highlightText(match.item.description, query)}</p>
				${renderProjectTags(match.item.tags)}
			</a>
		</li>
	`;
}

function renderResultsSection({ title, count, itemsHtml }: RenderSectionArgs): string {
	if (count === 0) return '';
	return `<div class="results-section">
		<p class="section-title">${title} (${count})</p>
		<ul class="results-list">${itemsHtml}</ul>
	</div>`;
}

function performSearch(query: string) {
	const elements = getSearchViewElements();
	if (!elements) return;

	const cleanQuery = query.trim().toLowerCase();
	if (cleanQuery === '') {
		resetSearchState(elements, true);
		return;
	}

	const matches = rankSearchMatches(cleanQuery);
	if (matches.length === 0) {
		resetSearchState(elements, false, query);
		return;
	}

	elements.suggestions.style.display = 'none';
	elements.emptyState.style.display = 'none';
	elements.resultsContainer.style.display = 'block';

	const blogs = matches.filter((m) => m.item.type === 'blog');
	const projects = matches.filter((m) => m.item.type === 'project');

	elements.resultsContainer.innerHTML =
		renderResultsSection({
			title: 'Blog Posts',
			count: blogs.length,
			itemsHtml: blogs.map((match) => renderBlogItem({ match, query })).join(''),
		}) +
		renderResultsSection({
			title: 'Portfolio Projects',
			count: projects.length,
			itemsHtml: projects.map((match) => renderProjectItem({ match, query })).join(''),
		});

	resultItems = Array.from(elements.resultsContainer.querySelectorAll('[data-search-item]')) as HTMLElement[];
	activeIndex = -1;
}

function updateActiveItem(direction: 'up' | 'down') {
	if (resultItems.length === 0) return;

	if (activeIndex >= 0 && activeIndex < resultItems.length) {
		resultItems[activeIndex].classList.remove('active');
	}

	const delta = direction === 'down' ? 1 : -1;
	activeIndex = (activeIndex + delta + resultItems.length) % resultItems.length;

	const newActiveItem = resultItems[activeIndex];
	newActiveItem.classList.add('active');
	newActiveItem.scrollIntoView({ block: 'nearest' });
}

function isSearchShortcut(e: KeyboardEvent): boolean {
	const hasModifier = e.metaKey || e.ctrlKey;
	return hasModifier && e.key.toLowerCase() === 'k';
}

function activateCurrentResult(e: KeyboardEvent) {
	if (activeIndex < 0 || activeIndex >= resultItems.length) return;
	e.preventDefault();
	resultItems[activeIndex].click();
}

function trapModalTabFocus(e: KeyboardEvent) {
	const focusable = Array.from(
		container?.querySelectorAll('input, button, [data-search-item]') || []
	) as HTMLElement[];
	if (focusable.length === 0) return;

	const first = focusable[0];
	const last = focusable[focusable.length - 1];
	const target = e.shiftKey ? last : first;
	const boundary = e.shiftKey ? first : last;

	if (document.activeElement === boundary) {
		e.preventDefault();
		target.focus();
	}
}

function handleModalKeyAction(e: KeyboardEvent) {
	switch (e.key) {
		case 'Escape':
			e.preventDefault();
			closeModal();
			return;
		case 'ArrowDown':
			e.preventDefault();
			updateActiveItem('down');
			return;
		case 'ArrowUp':
			e.preventDefault();
			updateActiveItem('up');
			return;
		case 'Enter':
			activateCurrentResult(e);
			return;
		case 'Tab':
			trapModalTabFocus(e);
			return;
		default:
			return;
	}
}

function handleGlobalKeydown(e: KeyboardEvent) {
	if (isSearchShortcut(e)) {
		e.preventDefault();
		if (modalOpen) {
			closeModal();
		} else {
			openModal();
		}
	}

	if (!modalOpen) return;
	handleModalKeyAction(e);
}

async function openWithQuery(query: string, triggerElement: HTMLElement | null = null) {
	openModal(triggerElement);
	if (input) {
		input.value = query;
	}
	await loadSearchIndex();
	if (!modal?.classList.contains('open')) return;
	performSearch(query);
	setTimeout(() => {
		if (modal?.classList.contains('open') && input) {
			input.focus();
			input.setSelectionRange(input.value.length, input.value.length);
		}
	}, 60);
}

function bindSearchListeners() {
	document.addEventListener('click', (e) => {
		const trigger = (e.target as HTMLElement).closest('.search-trigger');
		if (!trigger) return;
		e.preventDefault();
		openModal(trigger as HTMLElement);
	});

	modal?.addEventListener('click', (e) => {
		if (e.target === modal) {
			closeModal();
		}
	});

	closeBtn?.addEventListener('click', closeModal);

	input?.addEventListener('input', (e) => {
		performSearch((e.target as HTMLInputElement).value);
	});
	input?.addEventListener('focus', loadSearchIndex);

	document.addEventListener('mouseover', (e) => {
		if ((e.target as HTMLElement).closest('.search-trigger')) {
			loadSearchIndex();
		}
	});

	document.addEventListener('keydown', handleGlobalKeydown);
}

export function initSearch() {
	if (initialized) return { open: openModal, openWithQuery, close: closeModal, performSearch, executeFromAgent };
	initialized = true;

	modal = document.getElementById('search-modal');
	container = document.getElementById('search-modal-container');
	input = document.getElementById('search-input') as HTMLInputElement;
	closeBtn = document.getElementById('search-close-btn');
	suggestions = document.getElementById('search-suggestions');
	resultsContainer = document.getElementById('search-results');
	emptyState = document.getElementById('search-empty-state');
	queryDisplay = document.getElementById('search-query-display');

	bindSearchListeners();

	return { open: openModal, openWithQuery, close: closeModal, performSearch, executeFromAgent };
}

async function executeFromAgent(query: string) {
	await loadSearchIndex();
	openModal();
	if (input) {
		input.value = query;
	}
	performSearch(query);

	if (!searchIndex) {
		throw new Error('Search index failed to load.');
	}

	const cleanQuery = query.trim().toLowerCase();
	if (cleanQuery === '') {
		return JSON.stringify({ results: [] });
	}

	const matches = rankSearchMatches(cleanQuery).map((match) => ({
		title: match.item.title,
		description: match.item.description,
		url: match.item.url,
		type: match.item.type,
		tags: match.item.tags || [],
	}));

	return JSON.stringify({
		query,
		totalResultsCount: matches.length,
		results: matches.slice(0, 10),
	});
}
