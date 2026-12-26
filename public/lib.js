/**
 * Add all the libraries that you want to expose to the client here.
 * They are bundled and exposed by Webpack in the /lib.js file.
 */
import Fuse from 'fuse.js';
import DOMPurify from 'dompurify';
import localforage from 'localforage';
import Handlebars from 'handlebars';
import Bowser from 'bowser';
import { isProbablyReaderable, Readability } from '@mozilla/readability';
import moment from 'moment';
import { gzip } from 'fflate';
import { sha256 } from 'js-sha256';

export {
    Fuse,
    DOMPurify,
    localforage,
    Handlebars,
    Bowser,
    Readability,
    isProbablyReaderable,
    moment,
    gzip,
    sha256,
};
