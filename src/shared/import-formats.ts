// SPDX-FileCopyrightText: 2026 Rahul Sharma
// SPDX-License-Identifier: MIT

/** Keep the native picker, drag and drop, command search and UI hints in sync. */
export const videoTypes = ['MP4', 'MOV', 'WebM', 'MKV', 'M4V'] as const;
export const transcriptTypes = ['VTT', 'SRT'] as const;
export const videoFormats = new Intl.ListFormat('en', { type: 'disjunction' }).format(videoTypes);
export const videoExtensions = videoTypes.map(type => type.toLowerCase());
export const transcriptExtensions = transcriptTypes.map(type => type.toLowerCase());
