import {loadAccount, subscribeAccount} from '../services/accountClient.js';

export function initAccountStatus() {
    const parent = document.querySelector('#topbar-right');
    if (!parent || document.querySelector('#account-status')) return;
    const label = document.createElement('span');
    label.id = 'account-status';
    label.setAttribute('role', 'status');
    parent.prepend(label);
    subscribeAccount(account => {
        label.textContent = account.status === 'ready'
            ? account.user ? account.user.email : 'Local session'
            : account.status === 'signin-required' ? 'Sign-in required'
                : account.status === 'loading' ? 'Checking sign-in…' : 'Account unavailable';
        label.title = account.user ? `Signed in as ${account.user.email}`
            : account.status === 'ready' ? 'Local exports have no verified user attribution.'
                : 'Reload WebNMAP to check your sign-in.';
    });
    // Login availability must not delay map startup or data loading.
    void loadAccount().catch(() => {});
}
