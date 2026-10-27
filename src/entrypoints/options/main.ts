import { mount } from 'svelte';
import App from './App.svelte';
import './options.css';

export default mount(App, { target: document.getElementById('app')! });
