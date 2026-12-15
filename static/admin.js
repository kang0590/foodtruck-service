let adminMenus = [];
let adminOrders = [];
let offlineCart = {};

let storeOpen = false;
let storeReady = false;
let offlineSubmitting = false;
let activeAdminTab = "orders";

let toastTimer;
let refreshVersion = 0;
let historyVersion = 0;
let salesVersion = 0;


// =====================================
// 공통 함수
// =====================================

function formatPrice(price) {
    return Number(price).toLocaleString("ko-KR") + "원";
}

function escapeHTML(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
}

function getToday() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());

    const date = Object.fromEntries(
        parts.map(part => [part.type, part.value])
    );

    return `${date.year}-${date.month}-${date.day}`;
}

function updateClock() {
    document.getElementById("currentTime").textContent =
        new Date().toLocaleString("ko-KR", {
            timeZone: "Asia/Seoul"
        });
}

function showToast(message) {
    const toast = document.getElementById("toast");

    toast.textContent = message;
    toast.hidden = false;

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        toast.hidden = true;
    }, 3000);
}


// =====================================
// API 요청
// =====================================

async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
        cache: "no-store",
        ...options
    });

    const contentType =
        response.headers.get("content-type") || "";

    if (!contentType.includes("application/json")) {
        throw new Error("서버 응답을 확인해주세요.");
    }

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "요청에 실패했습니다.");
    }

    return data;
}


// =====================================
// 전체 데이터 불러오기
// =====================================

async function loadAdminData() {
    const version = ++refreshVersion;
    const today = getToday();

    try {
        const [menus, orders, store, sales] =
            await Promise.all([
                apiRequest("/api/menus"),
                apiRequest(`/api/admin/orders?date=${today}`),
                apiRequest("/api/store"),
                apiRequest(`/api/admin/sales?date=${today}`)
            ]);

        if (version !== refreshVersion) return;

        adminMenus = menus;

        adminOrders = orders.sort(
            (a, b) => a.id - b.id
        );

        storeOpen = store.is_open;
        storeReady = true;

        for (const id of Object.keys(offlineCart)) {
            const menu = adminMenus.find(
                m => m.id === Number(id)
            );

            if (!menu || menu.sold_out) {
                delete offlineCart[id];
            }
        }

        updateStoreStatus();
        updateDashboard(sales);
        renderOrders();
        renderOfflineMenus();
        updateOfflineCart();
        renderAdminMenus();

        document.querySelector(".live-badge").textContent =
            "● LIVE";

    } catch (error) {
        console.error(error);

        if (version !== refreshVersion) return;

        storeReady = false;

        document.querySelector(".live-badge").textContent =
            "연결 확인 필요";

        updateStoreStatus();
        updateOfflineCart();

        showToast("서버 연결을 확인해주세요.");
    }
}


// =====================================
// 영업 상태 관리
// =====================================

function updateStoreStatus() {
    const status = document.getElementById("storeStatus");
    const button = document.getElementById("storeToggleBtn");
    const description =
        document.getElementById("storeDescription");

    if (!storeReady) {
        status.textContent = "상태 확인 필요";
        button.disabled = true;
        description.textContent =
            "서버 연결 상태를 확인해주세요.";

        document.getElementById(
            "offlineClosedMessage"
        ).hidden = true;

        return;
    }

    button.disabled = false;

    if (storeOpen) {
        status.textContent = "● 영업 중";
        status.className = "store-status open";

        button.textContent = "영업 종료";
        button.className = "store-toggle-btn close-store";

        description.textContent =
            "현재 모바일 주문과 현장 주문을 받고 있습니다.";

    } else {
        status.textContent = "● 영업 종료";
        status.className = "store-status closed";

        button.textContent = "영업 시작";
        button.className = "store-toggle-btn open-store";

        description.textContent =
            "신규 주문이 중단되었습니다. 기존 주문은 처리할 수 있습니다.";
    }

    document.getElementById(
        "offlineClosedMessage"
    ).hidden = storeOpen;
}

async function toggleStore() {
    if (!storeReady) return;

    const nextStatus = !storeOpen;

    const message = nextStatus
        ? "영업을 시작하시겠습니까?"
        : "영업을 종료하시겠습니까?\n신규 주문이 중단됩니다.";

    if (!confirm(message)) return;

    const button = document.getElementById("storeToggleBtn");
    button.disabled = true;

    try {
        const data = await apiRequest("/api/admin/store", {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                is_open: nextStatus
            })
        });

        storeOpen = data.is_open;

        showToast(data.message);

        await loadAdminData();

    } catch (error) {
        showToast(error.message);
        updateStoreStatus();
    }
}


// =====================================
// 대시보드
// =====================================

function updateDashboard(sales) {
    const waiting = adminOrders.filter(
        order => order.status === "접수"
    ).length;

    const cooking = adminOrders.filter(
        order => order.status === "조리 중"
    ).length;

    const completed = adminOrders.filter(
        order => order.status === "완료"
    ).length;

    document.getElementById("totalOrders").textContent =
        adminOrders.length + "건";

    document.getElementById("waitingOrders").textContent =
        waiting + "건";

    document.getElementById("cookingOrders").textContent =
        cooking + "건";

    document.getElementById("completedOrders").textContent =
        completed + "건";

    document.getElementById("todaySales").textContent =
        formatPrice(sales.total_amount);

    document.getElementById("todayQuantity").textContent =
        sales.total_quantity + "개";
}


// =====================================
// 주문 상태 구분
// =====================================

function getStatusClass(status) {
    if (status === "접수") return "waiting";
    if (status === "조리 중") return "cooking";
    if (status === "완료") return "complete";

    return "";
}


// =====================================
// 주문 목록 출력
// =====================================

function renderOrders() {
    const orderList = document.getElementById("orderList");

    if (adminOrders.length === 0) {
        orderList.innerHTML = `
            <p class="empty-message">
                오늘 접수된 주문이 없습니다.
            </p>
        `;

        return;
    }

    orderList.innerHTML = adminOrders.map(order => {
        const statusClass = getStatusClass(order.status);

        const typeClass =
            order.order_type === "모바일"
                ? "mobile"
                : "offline";

        const items = order.items.map(item => `
            <div class="cart-item">
                <span>
                    ${escapeHTML(item.emoji)}
                    ${escapeHTML(item.name)}
                </span>

                <strong>
                    ${Number(item.quantity)}개
                </strong>
            </div>
        `).join("");

        let actionButton = "";
        let paymentGuide = "";

        if (order.status === "접수") {
            paymentGuide = `
                <div class="payment-guide">
                    💳 현장 결제 확인 후 조리를 시작해주세요.
                </div>
            `;

            actionButton = `
                <button
                    class="cooking-btn"
                    onclick="changeOrderStatus(
                        ${Number(order.id)},
                        '조리 중',
                        this
                    )">
                    조리 시작
                </button>
            `;

        } else if (order.status === "조리 중") {
            actionButton = `
                <button
                    class="complete-btn"
                    onclick="changeOrderStatus(
                        ${Number(order.id)},
                        '완료',
                        this
                    )">
                    조리 완료
                </button>
            `;

        } else {
            actionButton = `
                <div class="completed-text">
                    ✓ 조리 완료
                </div>
            `;
        }

        return `
            <div class="order-card ${statusClass}">

                <div class="order-card-header">

                    <h3>#${Number(order.id)}</h3>

                    <span class="badge ${typeClass}">
                        ${escapeHTML(order.order_type)}
                    </span>

                    <span class="badge ${statusClass}">
                        ${escapeHTML(order.status)}
                    </span>

                </div>

                <div class="order-time">
                    ${escapeHTML(order.created_at)}
                </div>

                <div class="order-items">
                    ${items}
                </div>

                <div class="order-card-total">
                    <span>주문 금액</span>
                    <strong>
                        ${formatPrice(order.total_price)}
                    </strong>
                </div>

                ${paymentGuide}

                <div class="order-actions">
                    ${actionButton}
                </div>

            </div>
        `;
    }).join("");
}


// =====================================
// 주문 상태 변경
// =====================================

async function changeOrderStatus(orderId, status, button) {
    if (status === "조리 중") {
        if (!confirm(
            "현장 결제 내역을 확인하셨나요?\n조리를 시작합니다."
        )) {
            return;
        }
    }

    button.disabled = true;

    try {
        await apiRequest(
            `/api/admin/orders/${orderId}/status`,
            {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    status: status
                })
            }
        );

        showToast(`#${orderId} 주문이 ${status} 상태로 변경되었습니다.`);

        await loadAdminData();

    } catch (error) {
        showToast(error.message);
        button.disabled = false;
    }
}


// =====================================
// 탭 변경
// =====================================

function showAdminTab(tab, button) {
    activeAdminTab = tab;

    const sections = [
        "orders",
        "offline",
        "menus",
        "history",
        "sales"
    ];

    sections.forEach(section => {
        document.getElementById(
            section + "Section"
        ).hidden = section !== tab;
    });

    document.querySelectorAll(".admin-tab").forEach(btn => {
        btn.classList.remove("active");
    });

    button.classList.add("active");

    if (tab === "history") {
        loadHistory();
    } else if (tab === "sales") {
        loadSales();
    }

    loadAdminData();
}


// =====================================
// 현장 주문 메뉴 출력
// =====================================

function renderOfflineMenus() {
    const menuList =
        document.getElementById("offlineMenuList");

    menuList.innerHTML = adminMenus.map(menu => {
        const quantity = offlineCart[menu.id] || 0;

        return `
            <div class="menu-card ${
                menu.sold_out ? "sold-out" : ""
            }">

                <div class="menu-icon">
                    ${escapeHTML(menu.emoji)}
                </div>

                <div class="menu-info">
                    <h3>${escapeHTML(menu.name)}</h3>

                    <p>
                        ${escapeHTML(menu.description)}
                    </p>

                    <strong class="menu-price">
                        ${formatPrice(menu.price)}
                    </strong>
                </div>

                ${menu.sold_out ? `
                    <span class="sold-out-label">
                        품절
                    </span>
                ` : `
                    <div class="quantity-control">

                        <button
                            onclick="changeOfflineQuantity(
                                ${Number(menu.id)}, -1
                            )"
                            ${quantity === 0 ||
                              !storeOpen ||
                              !storeReady ? "disabled" : ""}>
                            −
                        </button>

                        <span>${quantity}</span>

                        <button
                            class="plus-btn"
                            onclick="changeOfflineQuantity(
                                ${Number(menu.id)}, 1
                            )"
                            ${!storeOpen ||
                              !storeReady ? "disabled" : ""}>
                            +
                        </button>

                    </div>
                `}

            </div>
        `;
    }).join("");
}


// =====================================
// 현장 주문 수량 변경
// =====================================

function changeOfflineQuantity(id, change) {
    if (offlineSubmitting) return;

    if (!storeOpen || !storeReady) {
        showToast("현재 주문을 받을 수 없습니다.");
        return;
    }

    const menu = adminMenus.find(m => m.id === id);

    if (!menu || menu.sold_out) {
        showToast("품절 또는 판매 종료 메뉴입니다.");
        return;
    }

    const quantity = (offlineCart[id] || 0) + change;

    if (quantity > 99) {
        showToast("최대 99개까지 주문할 수 있습니다.");
        return;
    }

    if (quantity <= 0) {
        delete offlineCart[id];
    } else {
        offlineCart[id] = quantity;
    }

    renderOfflineMenus();
    updateOfflineCart();
}


// =====================================
// 현장 장바구니 계산
// =====================================

function updateOfflineCart() {
    const cartList =
        document.getElementById("offlineCartList");

    let totalPrice = 0;
    let html = "";

    adminMenus.forEach(menu => {
        const quantity = offlineCart[menu.id] || 0;

        if (quantity > 0 && !menu.sold_out) {
            const price = menu.price * quantity;

            totalPrice += price;

            html += `
                <div class="cart-item">
                    <span>
                        ${escapeHTML(menu.name)}
                        × ${quantity}
                    </span>

                    <strong>
                        ${formatPrice(price)}
                    </strong>
                </div>
            `;
        }
    });

    cartList.innerHTML = html || `
        <p class="empty-message">
            선택한 메뉴가 없습니다.
        </p>
    `;

    document.getElementById("offlineTotalPrice").textContent =
        formatPrice(totalPrice);

    const button =
        document.getElementById("offlineOrderBtn");

    button.disabled =
        totalPrice === 0 ||
        offlineSubmitting ||
        !storeOpen ||
        !storeReady;

    if (!offlineSubmitting) {
        button.textContent = !storeReady
            ? "연결 확인 중"
            : storeOpen
                ? "현장 주문 등록"
                : "영업 종료";
    }
}


// =====================================
// 현장 주문 등록
// =====================================

async function submitOfflineOrder() {
    if (offlineSubmitting) return;

    if (!storeOpen || !storeReady) {
        showToast("현재 영업 상태를 확인해주세요.");
        return;
    }

    const items = Object.entries(offlineCart)
        .map(([id, quantity]) => ({
            menu_id: Number(id),
            quantity: quantity
        }));

    if (items.length === 0) {
        showToast("메뉴를 선택해주세요.");
        return;
    }

    if (!confirm("현장 주문을 등록하시겠습니까?")) {
        return;
    }

    offlineSubmitting = true;

    const button =
        document.getElementById("offlineOrderBtn");

    button.disabled = true;
    button.textContent = "등록 중...";

    try {
        const data = await apiRequest("/api/admin/orders", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                items: items
            })
        });

        alert(
            "현장 주문 등록 완료!\n\n" +
            `주문번호 #${data.order_id}\n` +
            `주문 금액 ${formatPrice(data.total_price)}\n\n` +
            "현장 결제를 확인해주세요."
        );

        offlineCart = {};

        showAdminTab(
            "orders",
            document.querySelector(".admin-tab")
        );

    } catch (error) {
        alert(
            error.message +
            "\n재등록 전에 주문 목록을 확인해주세요."
        );

    } finally {
        offlineSubmitting = false;

        await loadAdminData();

        updateOfflineCart();
    }
}


// =====================================
// 메뉴 관리 화면
// =====================================

function renderAdminMenus() {
    const menuList =
        document.getElementById("adminMenuList");

    document.getElementById("adminMenuCount").textContent =
        `등록 메뉴 ${adminMenus.length} / 5`;

    document.getElementById("addMenuBtn").disabled =
        adminMenus.length >= 5;

    menuList.innerHTML = adminMenus.map(menu => `
        <div class="admin-menu-item">

            <div class="menu-icon">
                ${escapeHTML(menu.emoji)}
            </div>

            <div class="menu-info">

                <h3>${escapeHTML(menu.name)}</h3>

                <p>${escapeHTML(menu.description)}</p>

                <strong class="menu-price">
                    ${formatPrice(menu.price)}
                </strong>

            </div>

            <span class="badge ${
                menu.sold_out ? "waiting" : "complete"
            }">
                ${menu.sold_out ? "품절" : "판매 중"}
            </span>

            <button
                class="${
                    menu.sold_out
                        ? "available-btn"
                        : "soldout-btn"
                }"
                onclick="toggleSoldOut(
                    ${Number(menu.id)},
                    ${!menu.sold_out},
                    this
                )">

                ${menu.sold_out ? "품절 해제" : "품절 처리"}

            </button>

            <button
                class="delete-menu-btn"
                onclick="deleteMenu(${Number(menu.id)}, this)"
                ${adminMenus.length <= 3 ? "disabled" : ""}>

                삭제

            </button>

        </div>
    `).join("");
}


// =====================================
// 품절 설정 및 해제
// =====================================

async function toggleSoldOut(menuId, soldOut, button) {
    const menu = adminMenus.find(m => m.id === menuId);

    if (!menu) return;

    const action = soldOut ? "품절 처리" : "품절 해제";

    if (!confirm(`${menu.name} 메뉴를 ${action}하시겠습니까?`)) {
        return;
    }

    button.disabled = true;

    try {
        await apiRequest(
            `/api/admin/menus/${menuId}/sold-out`,
            {
                method: "PATCH",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    sold_out: soldOut
                })
            }
        );

        showToast(`${menu.name} ${action} 완료`);

        await loadAdminData();

    } catch (error) {
        showToast(error.message);
        button.disabled = false;
    }
}


// =====================================
// 메뉴 추가 팝업
// =====================================

function openMenuModal() {
    if (adminMenus.length >= 5) {
        showToast("최대 5개까지 등록할 수 있습니다.");
        return;
    }

    document.getElementById("menuForm").reset();

    document.getElementById("menuModal").showModal();
}

function closeMenuModal() {
    document.getElementById("menuModal").close();
}


// =====================================
// 메뉴 등록
// =====================================

async function addMenu(event) {
    event.preventDefault();

    const name =
        document.getElementById("menuName").value.trim();

    const price =
        Number(document.getElementById("menuPrice").value);

    const description =
        document.getElementById("menuDescription").value.trim();

    const emoji =
        document.getElementById("menuEmoji").value;

    if (!name || !Number.isInteger(price) || price <= 0) {
        alert("메뉴명과 가격을 확인해주세요.");
        return;
    }

    const button = document.getElementById("saveMenuBtn");

    button.disabled = true;

    try {
        const result = await apiRequest("/api/admin/menus", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                name,
                price,
                description,
                emoji
            })
        });

        closeMenuModal();

        showToast(result.message);

        await loadAdminData();

    } catch (error) {
        alert(error.message);

    } finally {
        button.disabled = false;
    }
}


// =====================================
// 메뉴 삭제
// =====================================

async function deleteMenu(menuId, button) {
    const menu = adminMenus.find(m => m.id === menuId);

    if (!menu) return;

    if (adminMenus.length <= 3) {
        showToast("최소 3개의 메뉴를 유지해야 합니다.");
        return;
    }

    if (!confirm(
        `${menu.name} 메뉴를 삭제하시겠습니까?\n` +
        "기존 주문 내역은 유지됩니다."
    )) {
        return;
    }

    button.disabled = true;

    try {
        const result = await apiRequest(
            `/api/admin/menus/${menuId}`,
            {
                method: "DELETE"
            }
        );

        delete offlineCart[menuId];

        showToast(result.message);

        await loadAdminData();

    } catch (error) {
        showToast(error.message);
        button.disabled = false;
    }
}


// =====================================
// 주문 내역 조회
// =====================================

async function loadHistory() {
    const date =
        document.getElementById("historyDate").value;

    if (!date) return;

    const version = ++historyVersion;

    try {
        const orders = await apiRequest(
            `/api/admin/orders?date=${encodeURIComponent(date)}`
        );

        if (version !== historyVersion) return;

        const totalPrice = orders.reduce(
            (sum, order) =>
                sum + Number(order.total_price),
            0
        );

        document.getElementById("historyCount").textContent =
            orders.length + "건";

        document.getElementById("historyTotal").textContent =
            formatPrice(totalPrice);

        const table =
            document.getElementById("historyTable");

        if (orders.length === 0) {
            table.innerHTML = `
                <tr>
                    <td colspan="6">
                        해당 날짜의 주문 내역이 없습니다.
                    </td>
                </tr>
            `;

            return;
        }

        table.innerHTML = orders.map(order => {
            const items = order.items.map(item =>
                `${escapeHTML(item.name)} × ${item.quantity}`
            ).join("<br>");

            return `
                <tr>
                    <td>#${Number(order.id)}</td>

                    <td>${escapeHTML(order.created_at)}</td>

                    <td>
                        <span class="badge ${
                            order.order_type === "모바일"
                                ? "mobile"
                                : "offline"
                        }">
                            ${escapeHTML(order.order_type)}
                        </span>
                    </td>

                    <td>${items}</td>

                    <td>
                        ${formatPrice(order.total_price)}
                    </td>

                    <td>
                        <span class="badge ${
                            getStatusClass(order.status)
                        }">
                            ${escapeHTML(order.status)}
                        </span>
                    </td>
                </tr>
            `;
        }).join("");

    } catch (error) {
        showToast(error.message);
    }
}


// =====================================
// 판매량 분석
// =====================================

async function loadSales() {
    const date =
        document.getElementById("salesDate").value;

    if (!date) return;

    const version = ++salesVersion;

    try {
        const data = await apiRequest(
            `/api/admin/sales?date=${encodeURIComponent(date)}`
        );

        if (version !== salesVersion) return;

        document.getElementById("salesOrderCount").textContent =
            data.completed_count + "건";

        document.getElementById("salesQuantity").textContent =
            data.total_quantity + "개";

        document.getElementById("salesAmount").textContent =
            formatPrice(data.total_amount);

        const chart =
            document.getElementById("salesChart");

        const table =
            document.getElementById("salesTable");

        if (data.sales.length === 0) {
            chart.innerHTML = `
                <p class="empty-message">
                    판매 내역이 없습니다.
                </p>
            `;

            table.innerHTML = `
                <tr>
                    <td colspan="4">
                        완료된 주문이 없습니다.
                    </td>
                </tr>
            `;

            return;
        }

        const maxQuantity = Math.max(
            ...data.sales.map(item => item.quantity)
        );

        chart.innerHTML = data.sales.map(item => {
            const percent =
                (item.quantity / maxQuantity) * 100;

            return `
                <div class="sales-chart-row">

                    <div class="sales-chart-label">
                        <span>
                            ${escapeHTML(item.emoji)}
                            ${escapeHTML(item.name)}
                        </span>

                        <strong>${item.quantity}개</strong>
                    </div>

                    <div class="sales-bar-background">

                        <div class="sales-bar"
                             style="width:${percent}%">
                        </div>

                    </div>

                </div>
            `;
        }).join("");

        table.innerHTML = data.sales.map((item, index) => `
            <tr>
                <td>${index + 1}위</td>

                <td>
                    ${escapeHTML(item.emoji)}
                    ${escapeHTML(item.name)}
                </td>

                <td>${item.quantity}개</td>

                <td>${formatPrice(item.amount)}</td>
            </tr>
        `).join("");

    } catch (error) {
        showToast(error.message);
    }
}


// =====================================
// 최초 실행 및 자동 갱신
// =====================================

document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("historyDate").value =
        getToday();

    document.getElementById("salesDate").value =
        getToday();

    document.getElementById("menuForm")
        .addEventListener("submit", addMenu);

    updateClock();

    loadAdminData();

    setInterval(updateClock, 1000);

    setInterval(() => {
        if (document.hidden) return;

        loadAdminData();

        if (activeAdminTab === "history") {
            loadHistory();
        }

        if (activeAdminTab === "sales") {
            loadSales();
        }

    }, 5000);
});