export type IconSource = {
	fileBaseUrl: string;
	homepageUrl: string;
	license: {
		name: string;
		url: string;
	};
	name: string;
	repositoryUrl: string;
};

export const iconSourceCatalog = {
	circum: {
		fileBaseUrl: 'https://github.com/Klarr-Agency/Circum-Icons/blob/main',
		homepageUrl: 'https://circumicons.com/',
		license: {
			name: 'MPL-2.0',
			url: 'https://github.com/Klarr-Agency/Circum-Icons/blob/main/LICENSE',
		},
		name: 'Circum Icons',
		repositoryUrl: 'https://github.com/Klarr-Agency/Circum-Icons',
	},
	lucide: {
		fileBaseUrl: 'https://github.com/lucide-icons/lucide/blob/main',
		homepageUrl: 'https://lucide.dev/',
		license: {
			name: 'ISC',
			url: 'https://github.com/lucide-icons/lucide/blob/main/LICENSE',
		},
		name: 'Lucide',
		repositoryUrl: 'https://github.com/lucide-icons/lucide',
	},
	phosphor: {
		fileBaseUrl: 'https://github.com/phosphor-icons/core/blob/main',
		homepageUrl: 'https://phosphoricons.com/',
		license: {
			name: 'MIT',
			url: 'https://github.com/phosphor-icons/core/blob/main/LICENSE',
		},
		name: 'Phosphor Icons',
		repositoryUrl: 'https://github.com/phosphor-icons/core',
	},
	radix: {
		fileBaseUrl: 'https://github.com/radix-ui/icons/blob/master',
		homepageUrl: 'https://icons.radix-ui.com/',
		license: {
			name: 'MIT',
			url: 'https://github.com/radix-ui/icons/blob/master/LICENSE',
		},
		name: 'Radix Icons',
		repositoryUrl: 'https://github.com/radix-ui/icons',
	},
} as const satisfies Record<string, IconSource>;

export type IconSourceId = keyof typeof iconSourceCatalog;
