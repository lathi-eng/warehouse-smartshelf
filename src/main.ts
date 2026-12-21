import './styles.css';
import { initSmartShelf } from './smartshelf';

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', () => initSmartShelf());
} else {
  initSmartShelf();
}
