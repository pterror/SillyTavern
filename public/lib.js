/**
 * Add all the libraries that you want to expose to the client here.
 * They are bundled and exposed by Webpack in the /lib.js file.
 */
import Fuse from 'fuse.js';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js';
import localforage from 'localforage';
import Handlebars from 'handlebars';
import css from '@adobe/css-tools';
import Bowser from 'bowser';
import { isProbablyReaderable, Readability } from '@mozilla/readability';
import { viewer } from '@pterror/interact-text/viewer';
import { GFM, parser as markdownParser } from '@lezer/markdown';
import { parseMixed } from '@lezer/common';
import { parser as htmlParser } from '@lezer/html';
import { definitionOf, gfmRules, htmlRules, markdownRules } from '@pterror/interact-markdown/rules';
import moment from 'moment';
import { gzip } from 'fflate';
import { sha256 } from 'js-sha256';

export {
    Fuse,
    DOMPurify,
    hljs,
    localforage,
    Handlebars,
    css,
    Bowser,
    Readability,
    isProbablyReaderable,
    viewer,
    markdownParser,
    GFM,
    htmlParser,
    parseMixed,
    markdownRules,
    gfmRules,
    htmlRules,
    definitionOf,
    moment,
    gzip,
    sha256,
};
